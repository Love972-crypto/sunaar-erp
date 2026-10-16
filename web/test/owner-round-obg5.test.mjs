/* Owner round, group OBG5 (org, targets, packages, change history).
 *
 * The owner's own decisions, OWNER_DECISIONS_2026-09-14.md tenth and
 * thirteenth batches:
 *   OB-17  remove the unused `three` dependency (nothing imports it).
 *   OB-25  the U225 Month control stays on all eight target pages, and its
 *          fixture helper and callers stay exactly as they are.
 *   OB-28  build the admin "Change history" panel over GET /api/org/history.
 *   OB-10  one source of truth for the compact breakpoint (its own guards
 *          live in design-r4-g2.test.mjs, where the routed decision is; the
 *          one check here is that OB-25's helper cannot drift from it).
 *
 * Pure file reads and pure model functions — no browser, no server, no
 * database. The rendered halves are web/test/org-history.browser.mjs (the
 * panel) and web/test/target-editors.browser.mjs (the Month control). One
 * OB-28 test also draws the panel on the server from an in-memory bundle
 * (9-Oct-2026): still no browser, and nothing is written to disk.
 *
 *   node --test web/test/owner-round-obg5.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMPACT_MAX_WIDTH } from './helpers/viewport.mjs';
import {
    ACCOUNT_CREATE_LADDER, SHOWROOM_ACCOUNT_ROLES, canEditAccount, isShowroomAccountRole, rolesCreatableBy,
} from '../src/utils/permissions.js';
import { userRoleOptions } from '../src/pages/org/userModel.js';
import {
    HISTORY_ACTION_WORDS, HISTORY_ROW_KEY_FIELDS, NOT_AVAILABLE, NOT_RECORDED, historyAction, historyActorAccount, historyActorName, historyActorRole,
    historyChangedFields, historyChanges, historyEntityId, historyListChange, historyReason, historyScopeFields,
    historyScopeText, historySource, historySummary, historyValueText, historyWhen, kittyCutoffEntityId,
    maySeeEntityHistory,
} from '../src/pages/org/entityHistoryModel.js';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/* ── OB-17: the unused `three` dependency is gone ─────────────────────── */

test('OB-17: nothing in web/src imports three, and it is out of the manifest and the lockfile', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.dependencies.three, undefined, 'web/package.json no longer depends on three');
    assert.equal(pkg.devDependencies.three, undefined);
    const lock = JSON.parse(read('package-lock.json'));
    assert.equal(lock.packages[''].dependencies.three, undefined, 'the lockfile root no longer asks for three');
    assert.equal(lock.packages['node_modules/three'], undefined, 'and the resolved package is gone with it');
    /* Nothing may have started importing it again. The 3D globe on the login
       page is `cobe`, which stays. */
    const sources = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(new URL(`../src/${dir}`, import.meta.url), { withFileTypes: true })) {
            const next = `${dir}${entry.name}`;
            if (entry.isDirectory()) walk(`${next}/`);
            else if (/\.(jsx?|css)$/.test(entry.name)) sources.push([next, read(`src/${next}`)]);
        }
    };
    walk('');
    const importers = sources.filter(([, text]) => /from\s+'three(\/[^']*)?'|require\('three(\/[^']*)?'\)|import\s+'three/.test(text));
    assert.deepEqual(importers.map(([file]) => file), [], 'no module imports three');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): this line used to assert
       "the globe still uses cobe" — it was the reason `cobe` stayed in the
       manifest when `three` went. The Cursor rebuild (724b0c0) replaced the
       login page's AuthLayout + Globe with the Anvatrix Focus layout and
       deleted components/Globe.jsx, so NO module imports cobe any more. That
       is a design decision, not a regression this file can undo, and removing
       the now-unused dependency is the owner's call (the same call OB-17 made
       for `three`) — so it is flagged, not silently fixed. What stays true is
       the OB-17 principle: a dependency is either imported or listed as
       knowingly unused here. */
    const cobeImported = sources.some(([, text]) => /from\s+'cobe'/.test(text));
    const KNOWN_UNUSED_PENDING_OWNER = ['cobe'];
    assert.ok(cobeImported || KNOWN_UNUSED_PENDING_OWNER.includes('cobe'),
        'cobe is either used by a globe or recorded as unused pending the owner');
    if (cobeImported) assert.ok(pkg.dependencies.cobe, 'an imported cobe must stay in the manifest');
    /* The owner also refused eslint, vitest, React Testing Library and hosted CI. */
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const refused of ['eslint', 'vitest', '@testing-library/react', '@testing-library/dom']) {
        assert.equal(allDeps[refused], undefined, `${refused} was refused by the owner and must not appear`);
    }
});

/* ── OB-25: the U225 Month control stays, and the decision is recorded ── */

test('OB-25: TargetMonthFilter keeps a month control for target pages', () => {
    const source = read('src/pages/targets/TargetMonthFilter.jsx');
    assert.match(source, /export function TargetMonthFilter\(\{ month, max, disabled = false, onChange \}\)/);
    assert.match(source, /Tools/);
    assert.match(source, /type: 'month'/);
    assert.match(source, /prettyMonth\(month\)/);
});

test('OB-25: the fixture helper and its two callers still drive the Month control', () => {
    const helper = read('test/helpers/targetMonthFilter.mjs');
    assert.match(helper, /export const PHONE_MAX_WIDTH = 599;/, 'the helper states the Tools phone width');
    for (const member of ['openDrawer', 'closeDrawer', 'triggerName', 'async pick(value)', 'applied:', 'async disabled()']) {
        assert.ok(helper.includes(member), `the helper still offers ${member}`);
    }
    for (const caller of ['test/target-editors.browser.mjs', 'test/rso-incentive.browser.mjs']) {
        assert.match(read(caller), /from '\.\/helpers\/targetMonthFilter\.mjs'/, `${caller} still drives the shared helper`);
    }
});

/* ── OB-24: Download XLSX on the Vendor Orders list ───────────────────── */

test('OB-24: the orders list exports in STAFF mode only, on the page’s own vendor check', () => {
    const list = read('src/pages/vendors/VendorOrdersList.jsx');
    assert.match(list, /const isVendor = user\?\.role === 'vendor';/, 'the existing vendor-mode check, unchanged');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild moved
       the button from <AppButton icon loading>…</AppButton> inside the header
       actions onto the Anvatrix PageHeader's `primary` slot, as
       <Button label="Download XLSX" disabled={exporting} />. The rule this
       test guards is unchanged and still asserted: the gate is the page's own
       isVendor check, it names no role, it runs exportOrders, and a running
       export cannot be started twice (disabled while exporting, plus the ref
       guard below). */
    assert.match(list, /primary=\{\s*!isVendor \? \(\s*<Button/, 'the button is gated on that check, never on a new role list');
    assert.match(list, /disabled=\{exporting\}/);
    assert.match(list, /onClick=\{exportOrders\}/);
    assert.match(list, /label="Download XLSX"/);
    assert.equal((list.match(/Download XLSX"/g) || []).length, 1, 'exactly one export button');
    /* The gate is the vendor check and nothing else: no role list was added
       for the export. (The page's one pre-existing role list, canFilterVendors,
       decides who may filter BY vendor and is untouched.) */
    const button = /primary=\{\s*!isVendor \? \([\s\S]*?\) : null/.exec(list)[0];
    assert.doesNotMatch(button, /role|super_admin|branch_manager|floor_manager/,
        'the export button names no role at all');
    assert.equal((list.match(/const canFilterVendors = /g) || []).length, 1, 'the existing role list is untouched');

    /* The existing API helper, with the SAME filters the list query sends,
       minus the page and page size (the export is the whole window). */
    assert.match(list, /const blob = await vendorOrderApi\.exportList\(exportParams\);/);
    assert.match(list, /const \{ page: _page, perPage: _perPage, \.\.\.rest \} = listParams;/);
    assert.match(read('src/api/vendorOrder.api.js'), /exportList:\s+\(params\)\s+=> blobGet\(`\/vendors\/orders\/export\.xlsx\$\{qs\(params\)\}`\),/,
        'no new API helper was added');
    /* Failures are read out with the app's own message helper, after the
       refusal is decoded out of the blob body. */
    assert.match(list, /getApiErrorMessage\(await readBlobError\(error\), 'Download failed\.'\)/);
    /* A second click while one export runs is refused by the ref guard. */
    assert.match(list, /if \(exportingRef\.current\) return;/);

    /* The route and its roles were already correct: the middleware is not touched. */
    const policy = fs.readFileSync(new URL('../../backend/src/middleware/exportPolicy.js', import.meta.url), 'utf8');
    assert.match(policy, /staffVendorOrders: roles\(\.\.\.VENDOR_ORDER_VIEW\),/, 'exportPolicy.js is unchanged');
    assert.match(policy, /const VENDOR_ORDER_VIEW = \['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'\];/);
});

test('OB-24: the rendered twin proves the staff run and the vendor run', () => {
    const fixture = read('test/vendor-filters.browser.mjs');
    assert.match(fixture, /role:'branch_manager'/, 'a branch_manager run exists');
    assert.match(fixture, /one click, one export request/, 'exactly one GET per click');
    assert.match(fixture, /\/api\/vendors\/orders\/export\.xlsx/);
    assert.match(fixture, /the sheet carries exactly the filters on screen/);
    assert.match(fixture, /the vendor list offers no staff export/);
    // Retired: pre-batch-18 design (the old six-control toolbar geometry and its
    // stated premise change). The fixture now checks the anvatrix Tools bar: every
    // control present, none overlapping, touch targets on phones.
    assert.match(fixture, /geometry\.controls\.length>=1/);
});

/* ── OB-28: the change-history panel ──────────────────────────────────── */

test('OB-28: the history client sends the endpoint’s own query, and only that', () => {
    const api = read('src/api/org.js');
    assert.match(api, /entityHistory:\s+\(\{ entityType, entityId, page \} = \{\}\) =>/);
    assert.match(api, /api\.get\(`\/org\/history\$\{qs\(\{ entity_type: entityType, entity_id: entityId, page \}\)\}`\)/,
        'entity_type, entity_id and page are the parameters org.controller.js reads');
    assert.match(api, /admin-only \(super_admin, admin\)/, 'and the helper records who may call it');
});

test('OB-28: role scope is the endpoint’s, and the panel can only narrow a screen', () => {
    for (const entityType of ['branch', 'employee', 'staff', 'category', 'target_scheme', 'incentive_config', 'scoring_config', 'kitty_cutoff']) {
        assert.equal(maySeeEntityHistory({ role: 'super_admin' }, entityType), true);
        assert.equal(maySeeEntityHistory({ role: 'admin' }, entityType), true);
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'inventory', 'user', 'vendor', undefined]) {
            assert.equal(maySeeEntityHistory({ role }, entityType), false, `${role} may not read a change`);
        }
    }
    /* An admin account's history follows the Admins policy: super admin only,
       exactly as org.controller.js getEntityHistory refuses it. */
    assert.equal(maySeeEntityHistory({ role: 'super_admin' }, 'admin'), true);
    assert.equal(maySeeEntityHistory({ role: 'admin' }, 'admin'), false);
    assert.equal(maySeeEntityHistory(null, 'branch'), false);
});

test('OB-28: every screen the panel is mounted on is already admin-scoped', () => {
    const app = read('src/App.jsx');
    assert.match(app, /const PRIV_ROLES\s+= \['super_admin', 'admin'\];/);
    assert.match(app, /const TARGET_SET_ROLES = \['super_admin', 'admin'\];/);
    /* CHANGED PREMISE, 22-Sep-2026 (owner decision, sixteenth batch — who may
       create a user account): /org/users is no longer routed behind PRIV_ROLES.
       It now also admits branch_manager, manager and floor_manager, who may
       CREATE a login account downwards inside their own showrooms.

       CHANGED AGAIN the same day, and this is why the guard is spelt
       differently below: the owner widened those three rungs from create-only
       to "dekh bhi paye, edit bhi kr paye, bs delete na kr paye" — they now
       SEE their own showrooms' accounts and may CHANGE one they could have
       created. So they DO have a record to edit, and withholding the panel
       must be explicit rather than incidental. UsersList's guard is therefore
       read from the renamed flag, `!scoped`. (The flag was `createOnly`; the
       name stopped being true when the rungs stopped being create-only.)

       The OB-28 invariant is unchanged and is still proved, twice over:
         - UsersList withholds the panel from those rungs EXPLICITLY (the
           `!scoped && drawer.editing &&` guard asserted below), rather than
           relying on their having no record to edit; and
         - maySeeEntityHistory already refuses all three (the test above), and
           GET /api/org/history stays admin-only on the server.
       USER_CREATE_ROLES is asserted to be exactly PRIV_ROLES plus those three,
       so this cannot quietly widen further. */
    assert.match(app, /const USER_CREATE_ROLES = \[\.\.\.PRIV_ROLES, 'branch_manager', 'manager', 'floor_manager'\];/);
    const usersList = read('src/pages/org/UsersList.jsx');
    assert.match(usersList,
        /\{!scoped && drawer\.editing && <EntityHistoryPanel /,
        'UsersList withholds the change-history panel from the three showroom rungs');
    /* The flag it is read from is the showroom-rung test itself, so the guard
       cannot be satisfied by some unrelated boolean that happens to be named
       `scoped`. */
    assert.match(usersList, /const scoped = isShowroomAccountRole\(actor\);/);
    const mounted = [
        ['pages/org/BranchesList.jsx', 'BranchesList', 'PRIV_ROLES'],
        ['pages/org/UsersList.jsx', 'UsersList', 'USER_CREATE_ROLES'],
        ['pages/org/AdminsList.jsx', 'AdminsList', 'SUPER_ADMIN_ONLY'],
        ['pages/org/StaffList.jsx', 'StaffList', 'PRIV_ROLES'],
        ['pages/org/CategoriesList.jsx', 'CategoriesList', 'PRIV_ROLES'],
        ['pages/targets/SetShowroomTargets.jsx', 'SetShowroomTargets', 'TARGET_SET_ROLES'],
        ['pages/targets/SetRsoTargets.jsx', 'SetRsoTargets', 'TARGET_SET_ROLES'],
        ['pages/targets/SetRsoIncentive.jsx', 'SetRsoIncentive', 'TARGET_SET_ROLES'],
        ['pages/targets/SetStaffIncentive.jsx', 'SetStaffIncentive', 'TARGET_SET_ROLES'],
        ['pages/targets/SetScoring.jsx', 'SetScoring', 'TARGET_SET_ROLES'],
        ['pages/targets/KittySchemes.jsx', 'KittySchemes', 'TARGET_SET_ROLES'],
    ];
    for (const [file, component, roles] of mounted) {
        assert.match(read(`src/${file}`), /<EntityHistoryPanel /, `${file} mounts the panel`);
        assert.ok(app.includes(`<ProtectedRoute roles={${roles}}><${component} />`),
            `${component} is routed behind ${roles}, so the panel never widens its audience`);
    }
    /* The screens a wider role can open must NOT carry it: the Target
       dashboard and the incentive payout are CORE_STAFF_ROLES. */
    for (const file of ['pages/targets/TargetDashboard.jsx', 'pages/targets/RsoIncentivePayout.jsx', 'pages/org/OrgDashboard.jsx', 'pages/org/RecentActivity.jsx']) {
        assert.doesNotMatch(read(`src/${file}`), /EntityHistoryPanel/, `${file} must not carry the admin-only panel`);
    }
});

test('OB-28: the panel is a SectionCard + the shared table, fixed 50, silent until opened', () => {
    const panel = read('src/pages/org/EntityHistoryPanel.jsx');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild (724b0c0)
       moved every page off components/shared (SectionCard + AppDataTable +
       MobileDataCard) onto the Anvatrix layer. The panel now renders the
       Anvatrix Banner / EmptyState / Pager / RecordList / SkeletonRows and a
       Show/Hide history toggle. The invariants below are the same ones as
       before, re-spelt for that markup: shared components only, silent until
       opened, loading / error / retry / empty inside the panel, server page
       numbers, the canonical page size, read-only. */
    assert.match(panel, /import \{ Banner, EmptyState, Pager, RecordList, SkeletonRows \} from '\.\.\/\.\.\/anvatrix\/Data\.jsx';/,
        'shared components only — no forked table, no one-off pagination');
    assert.doesNotMatch(panel, /<table|<tbody|<tr[\s>]/, 'no hand-rolled table');
    assert.match(panel, /const \[open, setOpen\] = useState\(defaultOpen\);/);
    /* PREMISE CHANGED (adversarial review, medium finding): the options now
       also override the app-wide 60-second cache. `enabled: open` — the part
       this test was written for — is unchanged and still asserted here; the
       freshness half has its own test below. */
    assert.match(panel, /\{ enabled: open, placeholderData: \(previous\) => previous, staleTime: 0, refetchOnMount: 'always' \}/,
        'a closed section issues no request at all, and an open one never serves a cached trail');
    assert.match(panel, /<div id=\{sectionId\} className="ax-section">/);
    assert.match(panel, /\{open \? \(/, 'nothing but the toggle renders while closed');
    /* Loading, empty and error all render inside the one panel. */
    assert.match(panel, /historyQ\.loading && !historyQ\.error && !historyQ\.data \? <SkeletonRows/);
    assert.match(panel, /historyQ\.error \? \(\s*<Banner tone="danger"/);
    assert.match(panel, /onClick=\{historyQ\.refetch\}/);
    assert.match(panel, /title="No recorded changes"/);
    /* Pagination comes from the server's own page numbers; the page size is
       the canonical constant, never a literal 15. */
    assert.match(panel, /pages=\{pagination\?\.pages \?\? 0\}/);
    assert.match(panel, /records=\{pagination\?\.total \?\? 0\}/);
    assert.match(panel, /ENTITY_HISTORY_PAGE_SIZE = PAGINATION_PAGE_SIZE/);
    assert.doesNotMatch(panel.replace(/\/\*[\s\S]*?\*\//g, ''), /\b50\b/, 'no page size is retyped in the panel');
    /* It is read-only: no mutation helper is even imported. */
    assert.doesNotMatch(panel, /api\.(post|put|delete)|orgApi\.(branch|user|admin|staff|category)(Create|Update|Delete)/,
        'the panel never writes');
});

test('OB-28: missing data reads as words, never as blank or zero', () => {
    const event = {
        id: 1, action: 'update', actor_type: 'employee', actor_id: 7, actor_name: '  Asha  ',
        actor_role: 'branch_manager', reason: '  Corrected the address  ', source_ref: 'PUT /api/org/branches/101',
        created_at: '2026-09-20T04:30:00.000Z',
        before_state: { code: 'QA1', is_active: true }, after_state: { code: 'QA1', is_active: false },
    };
    assert.equal(historyActorName(event), 'Asha');
    assert.equal(historyActorRole(event), 'branch_manager', 'the stored role string, never renamed');
    assert.equal(historyActorAccount(event), 'employee #7');
    assert.equal(historyReason(event), 'Corrected the address');
    assert.equal(historySource(event), 'PUT /api/org/branches/101');
    assert.match(historyWhen(event), / IST$/);

    const unrecorded = { id: 2, action: 'update', actor_name: null, actor_role: null, actor_type: null, actor_id: null, reason: null, source_ref: null, created_at: null };
    assert.equal(historyActorName(unrecorded), NOT_AVAILABLE, 'an unknown actor reads "Not available"');
    assert.equal(historyActorRole(unrecorded), NOT_AVAILABLE);
    assert.equal(historyActorAccount(unrecorded), NOT_AVAILABLE);
    assert.equal(historyWhen(unrecorded), NOT_AVAILABLE);
    assert.equal(historyReason(unrecorded), NOT_RECORDED, 'a reason nobody typed reads "Not recorded"');
    assert.equal(historySource(unrecorded), NOT_RECORDED);
    /* Never a zero, never an empty string, for any of them. */
    for (const text of [historyActorName(unrecorded), historyActorRole(unrecorded), historyWhen(unrecorded),
        historyReason(unrecorded), historySource(unrecorded), historyActorAccount(unrecorded)]) {
        assert.notEqual(text, '');
        assert.notEqual(text, '0');
        assert.notEqual(text, '—');
    }
    /* A value of 0 or false in a state is a real figure and stays one. */
    assert.equal(historyValueText(0), '0');
    assert.equal(historyValueText(false), 'false');
    assert.equal(historyValueText(''), NOT_RECORDED);
    assert.equal(historyValueText(null), NOT_RECORDED);
    assert.equal(historyValueText(undefined), NOT_RECORDED);
    /* PREMISE CHANGED (adversarial review, low finding): a stored LIST used to
       print as one JSON string. The Target states are row arrays — every
       store_targets row of every selected showroom (targets.service.js
       readStoreTargetsState), whole slab/gate/tag lists for an RSO incentive —
       so one expanded row printed the array twice as an unreadable wall inside
       a FormDrawer-width column. It now leads with the count, which is the
       fact an admin acts on, and shows the first entries. Scalars, 0 and false
       are untouched above, and nothing is rounded or invented.
       Since 9-Oct-2026 this is the text of a list on ONE side of a change (a
       create, a delete). A list on both sides is read row by row: the
       "inside a list" tests below. */
    assert.equal(historyValueText([1, 2]), '2 rows: 1, 2');
    assert.equal(historyValueText([1]), '1 row: 1');
    assert.equal(historyValueText([]), 'No rows', 'an empty stored list is empty, not "0"');
    assert.equal(historyValueText([{ branch_id: 101 }, { branch_id: 102 }, { branch_id: 103 }, { branch_id: 104 }]),
        '4 rows: {"branch_id":101}, {"branch_id":102} · and 2 more',
        'the whole list’s length is stated, and the first rows are shown in full');
    /* An object state is still printed as stored. */
    assert.equal(historyValueText({ kitty_basis: 'gross' }), '{"kitty_basis":"gross"}');
});

test('OB-28: a row names WHICH record inside the entity it changed', () => {
    /* backend/src/services/targets.service.js writes EVERY incentive_config
       event of a month against the scheme id — the RSO scheme at :1430/:3263
       and each staff class at :1570 — so one trail holds all four. The class
       is identical in before and after, so it is not a "changed field"; it is
       the record's identity, and the row has to say it. */
    const staffEdit = (staffClass) => ({
        action: 'update',
        before_state: { period_month: '2026-09', staff_class: staffClass, slabs: [{ tier: 1, rate: 1 }] },
        after_state: { period_month: '2026-09', staff_class: staffClass, slabs: [{ tier: 1, rate: 2 }] },
    });
    assert.equal(historySummary(staffEdit('store_manager')), 'slabs',
        'the change itself is just "slabs" — identical on every class');
    assert.equal(historyScopeText(staffEdit('store_manager')), 'period_month 2026-09 · staff_class store_manager');
    assert.equal(historyScopeText(staffEdit('rso')), 'period_month 2026-09 · staff_class rso');
    assert.notEqual(historyScopeText(staffEdit('rso')), historyScopeText(staffEdit('floor_manager')),
        'two classes of the same scheme can never read identically');
    assert.deepEqual(historyScopeFields(staffEdit('other_staff')), [
        { field: 'period_month', value: '2026-09' },
        { field: 'staff_class', value: 'other_staff' },
    ], 'the stored keys, printed under the keys the writer used');

    /* target_scheme likewise holds showroom targets AND RSO targets: `part`
       and the selected ids are what tell them apart (readStoreTargetsState /
       readRsoTargetsState). A scope id list is read out in full. */
    const storeTargets = {
        action: 'update',
        before_state: { period_month: '2026-09', part: 'store_targets', branch_ids: [101, 102], store_targets: [] },
        after_state: { period_month: '2026-09', part: 'store_targets', branch_ids: [101, 102], store_targets: [{ head_slug: 'sale' }] },
    };
    assert.equal(historyScopeText(storeTargets), 'period_month 2026-09 · part store_targets · branch_ids 101, 102');
    assert.equal(historyScopeText({ ...storeTargets, before_state: { period_month: '2026-09', part: 'rso_targets', rso_keys: ['QA1|7'] }, after_state: null }),
        'period_month 2026-09 · part rso_targets · rso_keys QA1|7');

    /* An Organisation record IS the entity id, so it stores no identity key
       and nothing is printed — no invented "Record" line. */
    assert.equal(historyScopeText({ action: 'update', before_state: { code: 'QA1' }, after_state: { code: 'QA2' } }), null);
    assert.equal(historyScopeText({ action: 'lock' }), null);
    assert.deepEqual(historyScopeFields({ action: 'lock' }), []);
    /* A create has no before state, so the identity is still unambiguous. */
    assert.equal(historyScopeText({ action: 'create', before_state: null, after_state: { period_month: '2026-09', staff_class: 'rso', slabs: [] } }),
        'period_month 2026-09 · staff_class rso');
    /* If a key genuinely moved it is a CHANGE, not an identity, and it stays
       in "What changed" rather than being asserted as this row's record. */
    const moved = { action: 'update', before_state: { staff_class: 'rso' }, after_state: { staff_class: 'other_staff' } };
    assert.equal(historyScopeText(moved), null);
    assert.equal(historySummary(moved), 'staff_class');
});

test('OB-28: every screen that shares one audited id labels the trail as that record', () => {
    /* The five Target editors sit on THREE audited ids, not six: both target
       screens read target_scheme, both incentive screens read incentive_config.
       A label naming one tab ("this month's staff incentive") would present the
       other tabs' changes as that tab's. */
    /* TEST TIGHTENED (24-Sep-2026): the Cursor rebuild gave SetShowroomTargets
       a Pager with its own recordLabel="Showrooms" ABOVE the history panel, so
       "the first recordLabel in the file" stopped meaning the panel's label.
       The label is now read from the <EntityHistoryPanel> element itself. */
    const label = (file) => /<EntityHistoryPanel [^>]*recordLabel="([^"]+)"/.exec(read(`src/pages/targets/${file}`))[1];
    assert.equal(label('SetShowroomTargets.jsx'), 'this month’s target scheme');
    assert.equal(label('SetRsoTargets.jsx'), 'this month’s target scheme');
    assert.equal(label('SetRsoIncentive.jsx'), 'this month’s incentive scheme');
    assert.equal(label('SetStaffIncentive.jsx'), 'this month’s incentive scheme');
    assert.equal(label('SetScoring.jsx'), 'this month’s scoring scheme');
    /* Kitty cut-offs really are audited per month, so that label stays. */
    assert.equal(label('KittySchemes.jsx'), 'this month’s Kitty cut-offs');

    const panel = read('src/pages/org/EntityHistoryPanel.jsx');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): the table row, phone card
       and expanded detail were three renderings; the Anvatrix RecordList is
       one item per event, used at every width. The rule is unchanged: every
       event names WHICH record it changed, both as its own fact and inside
       "What changed". */
    assert.match(panel, /\.\.\.\(scope \? \[\{ k: 'Record', v: scope \}\] : \[\]\)/,
        'each event states its record as its own fact');
    assert.match(panel, /\{ k: 'What changed', v: scopedSummary\(row\) \}/,
        'and "What changed" carries the record alongside the change');
    assert.match(panel, /const scope = historyScopeText\(row\);/);
});

test('OB-28: the trail is never served from the 60-second cache', () => {
    /* api/queryClient.js gives every query staleTime 60s, and nothing
       invalidates ['org','history'] — the save mutations invalidate their own
       lists only. Without an override, an admin who saves a record and reopens
       its history within the minute is shown the trail WITHOUT the change just
       made, and a trail missing its newest row is indistinguishable from a
       complete one. */
    const defaults = read('src/api/queryClient.js');
    assert.match(defaults, /staleTime:\s+60_000/, 'the app-wide default this panel has to override');
    const src = read('src/pages/org/EntityHistoryPanel.jsx');
    assert.match(src, /enabled: open, placeholderData: \(previous\) => previous, staleTime: 0, refetchOnMount: 'always'/,
        'the panel re-reads the trail every time it is opened or remounted');
    /* Still nothing invalidates the key, which is exactly why the override is
       the fix rather than an invalidation somewhere else. */
    const invalidations = ['src/pages/org/BranchesList.jsx', 'src/pages/org/UsersList.jsx', 'src/pages/org/AdminsList.jsx',
        'src/pages/org/StaffList.jsx', 'src/pages/org/CategoriesList.jsx']
        .map((file) => read(file))
        .filter((source) => /invalidateQueries\(\{ queryKey: \['org', 'history'/.test(source));
    assert.deepEqual(invalidations, [], 'no save invalidates the history key — the panel refetches itself instead');
});

test('OB-28: what changed is read from the stored states, by their stored keys', () => {
    const update = {
        action: 'update',
        before_state: { code: 'QA1', location: 'Old Street', is_active: true },
        after_state: { code: 'QA1', location: 'New Street', is_active: false },
    };
    assert.deepEqual(historyChangedFields(update), [
        { field: 'location', before: 'Old Street', after: 'New Street' },
        { field: 'is_active', before: true, after: false },
    ], 'only the fields that actually moved, under the keys the table stores');
    assert.equal(historySummary(update), 'location, is_active');

    assert.equal(historySummary({ action: 'create', before_state: null, after_state: { code: 'N18', is_active: true } }),
        'Recorded: code, is_active');
    assert.equal(historySummary({ action: 'delete', before_state: { code: 'N18' }, after_state: null }), 'Removed: code');
    /* A command event (lock, copy, finalize) that stored no state at all says
       so rather than showing an empty cell. */
    assert.equal(historySummary({ action: 'lock' }), NOT_RECORDED);
    assert.deepEqual(historyChangedFields({ action: 'lock' }), []);
    /* A password change is recorded as a flag; the hash never is. */
    assert.equal(historySummary({ action: 'update', before_state: { email: 'a@b.invalid' }, after_state: { email: 'a@b.invalid', password_changed: true } }),
        'password_changed');
});

/* ── OB-28, the inside of a list (owner 9-Oct-2026) ───────────────────────

   A save of a month's plan replaces whole lists, so the slabs of an RSO
   incentive config are audited as every slab row before and every slab row
   after. Read as two values they printed the first two rows of each side:
   twice the same two rows, and the rate that moved nowhere on the screen. A
   field that is a list on BOTH sides is now read row by row. A list on one
   side only, and every value that is not a list, reads exactly as before
   (the historyValueText assertions above are unchanged). */

/* A state as GET /api/org/history returns it. PostgreSQL keeps a jsonb
   object's keys sorted by length, then by bytes, so a slab row comes back as
   { note, rate, tier, basis, head_slug, rate_type, threshold_pct }. A row's
   identity is never its first keys, and the model must not rely on it. */
const jsonb = (value) => {
    if (Array.isArray(value)) return value.map(jsonb);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value)
            .sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
            .map((key) => [key, jsonb(value[key])]));
    }
    return value;
};
/* Rows shaped as backend/src/services/targets.service.js stores them
   (readRsoIncentiveState): numerics stay the text the database returns. */
const slab = (head, tier, threshold, rate, more = {}) => jsonb({
    head_slug: head, tier, threshold_pct: threshold, rate, rate_type: 'pct', basis: 'own_target', note: null, ...more,
});
const gate = (head, metric, threshold, more = {}) => jsonb({
    head_slug: head, staff_class: 'rso', gate_metric: metric, gate_category: null, threshold_pct: threshold, slabs_down: 1, direction: 'down', note: null, ...more,
});

test('OB-28 lists: a row that changed is named, and only its fields that differ are printed', () => {
    /* The Target row the browser twin stores (org-history.browser.mjs
       schemeEvents). It read "1 row: {…100} → 1 row: {…200}". */
    assert.deepEqual(historyListChange(
        [{ head_slug: 'sale', tier: 1, resolved_value: 100 }],
        [{ head_slug: 'sale', tier: 1, resolved_value: 200 }],
    ), {
        summary: '1 row → 1 row · 1 changed',
        rows: [{ label: 'Changed row · head_slug sale · tier 1', lines: ['resolved_value 100 → 200'] }],
        more: null,
    });

    /* One row of a month's ladder. The row is named by head_slug and tier in
       that order although the stored row leads with note, rate and tier; the
       fields that differ follow in their stored order; a value is the text the
       audit table holds, never rounded; and a note that held nothing reads
       "Not recorded", as an empty value does on every other line of the panel. */
    const ladder = [slab('antique', 1, '0.00000000', '0.10000000'), slab('diamond', 1, '0.00000000', '0.25000000'),
        slab('diamond', 2, '50.00000000', '0.50000000'), slab('kitty', 1, '0.00000000', '3.00000000')];
    assert.deepEqual(Object.keys(ladder[0]), ['note', 'rate', 'tier', 'basis', 'head_slug', 'rate_type', 'threshold_pct']);
    const corrected = ladder.map((row) => (row.head_slug === 'diamond' && row.tier === 2
        ? { ...row, rate: '0.40000000', basis: 'showroom_share', note: 'owner 9-Oct' } : row));
    assert.deepEqual(historyListChange(ladder, corrected), {
        summary: '4 rows → 4 rows · 1 changed',
        rows: [{
            label: 'Changed row · head_slug diamond · tier 2',
            lines: ['note Not recorded → owner 9-Oct', 'rate 0.50000000 → 0.40000000', 'basis own_target → showroom_share'],
        }],
        more: null,
    });
});

test('OB-28 lists: an added or a removed row is told as that, and the rows below it are left alone', () => {
    /* The Collection slabs are taken out, one Diamond threshold is retyped and
       a Diamond slab is added. Compared place by place this is three changed
       rows and a removed one (a Collection row "became" a Diamond row); read
       row by row it is what the admin did. Diamond tier 1 stands two places
       higher and is not mentioned: nothing in it moved. */
    const before = [slab('antique', 1, '0.00000000', '0.10000000'),
        slab('collection', 1, '90.00000000', '1000.00000000', { rate_type: 'flat' }), slab('collection', 2, '100.00000000', '1500.00000000', { rate_type: 'flat' }),
        slab('diamond', 1, '0.00000000', '0.25000000'), slab('diamond', 2, '50.00000000', '0.50000000')];
    const after = [before[0], before[3], { ...before[4], threshold_pct: '9.00000000' },
        slab('diamond', 3, '10.00000000', '0.80000000', { basis: 'showroom_share' })];
    assert.deepEqual(historyListChange(before, after), {
        summary: '5 rows → 4 rows · 1 changed · 1 added · 2 removed',
        rows: [
            { label: 'Removed row · head_slug collection · tier 1', lines: ['rate 1000.00000000 · basis own_target · rate_type flat · threshold_pct 90.00000000'] },
            { label: 'Removed row · head_slug collection · tier 2', lines: ['rate 1500.00000000 · basis own_target · rate_type flat · threshold_pct 100.00000000'] },
            { label: 'Changed row · head_slug diamond · tier 2', lines: ['threshold_pct 50.00000000 → 9.00000000'] },
            { label: 'Added row · head_slug diamond · tier 3', lines: ['rate 0.80000000 · basis showroom_share · rate_type pct · threshold_pct 10.00000000'] },
        ],
        more: null,
    });
    /* An added or removed row says what it holds once: its identity is in the
       label and is not repeated, and its empty note is not a "Not recorded". */
    for (const row of historyListChange(before, after).rows) {
        assert.doesNotMatch(row.lines.join(' '), /head_slug|tier|Not recorded|null/);
    }

    /* The same save with the whole ladder moved to showroom share, so EVERY
       row changed and no untouched row is left to line the two lists up by.
       Each row is still compared with the row of its own head and tier: by
       place, Collection tier 1 would be "changed" into Diamond tier 1. */
    const share = (row, more = {}) => ({ ...row, basis: 'showroom_share', ...more });
    assert.deepEqual(historyListChange(before, [share(before[0]), share(before[3]), share(before[4], { threshold_pct: '9.00000000' }), after[3]]), {
        summary: '5 rows → 4 rows · 3 changed · 1 added · 2 removed',
        rows: [
            { label: 'Changed row · head_slug antique · tier 1', lines: ['basis own_target → showroom_share'] },
            { label: 'Removed row · head_slug collection · tier 1', lines: ['rate 1000.00000000 · basis own_target · rate_type flat · threshold_pct 90.00000000'] },
            { label: 'Removed row · head_slug collection · tier 2', lines: ['rate 1500.00000000 · basis own_target · rate_type flat · threshold_pct 100.00000000'] },
            { label: 'Changed row · head_slug diamond · tier 1', lines: ['basis own_target → showroom_share'] },
            { label: 'Changed row · head_slug diamond · tier 2', lines: ['basis own_target → showroom_share', 'threshold_pct 50.00000000 → 9.00000000'] },
            { label: 'Added row · head_slug diamond · tier 3', lines: ['rate 0.80000000 · basis showroom_share · rate_type pct · threshold_pct 10.00000000'] },
        ],
        more: null,
    });

    /* A list kept in the order it was typed (gates, tag bonuses) has no tier:
       a gate added above the others is one added row. */
    const gates = [gate('diamond', 'store_total_sale', '80.00'), gate('kitty', 'collection', '75.00')];
    assert.deepEqual(historyListChange(gates, [gate('antique', 'store_total_sale', '80.00'), ...gates]), {
        summary: '2 rows → 3 rows · 1 added',
        rows: [{ label: 'Added row · staff_class rso · head_slug antique · gate_metric store_total_sale', lines: ['direction down · slabs_down 1 · threshold_pct 80.00'] }],
        more: null,
    });

    /* An empty list is a list: a month's first save reads as its rows added,
       and a cleared list as its rows removed. */
    assert.equal(historyListChange([], gates).summary, 'No rows → 2 rows · 2 added');
    assert.deepEqual(historyListChange([], gates).rows.map((row) => row.label), [
        'Added row · staff_class rso · head_slug diamond · gate_metric store_total_sale',
        'Added row · staff_class rso · head_slug kitty · gate_metric collection',
    ]);
    assert.equal(historyListChange(gates, []).summary, '2 rows → No rows · 2 removed');
});

test('OB-28 lists: the same rows in another order are said to be that, never removed and added', () => {
    const gates = [gate('diamond', 'store_total_sale', '80.00'), gate('antique', 'store_total_sale', '80.00'), gate('kitty', 'collection', '75.00')];
    assert.deepEqual(historyListChange(gates, [gates[2], gates[0], gates[1]]), {
        summary: '3 rows → 3 rows · same rows in a different order', rows: [], more: null,
    });
    assert.deepEqual(historyListChange([101, 102], [102, 101]), {
        summary: '2 rows → 2 rows · same rows in a different order', rows: [], more: null,
    });
    /* A value stored twice that lost one copy is a removed row, not an order
       change: the copy that is left is matched to the one still in its place. */
    assert.deepEqual(historyListChange([7, 8, 7], [8, 7]), {
        summary: '3 rows → 2 rows · 1 removed', rows: [{ label: 'Removed', lines: ['7'] }], more: null,
    });
    /* The field is still reported (the stored value did move), as that one line. */
    assert.deepEqual(historyChanges({ action: 'update', before_state: { gates }, after_state: { gates: [gates[2], gates[0], gates[1]] } })
        .map(({ field, text }) => ({ field, text })), [{ field: 'gates', text: '3 rows → 3 rows · same rows in a different order' }]);

    /* With a real change beside it the change is spelt out and the order is a word. */
    assert.deepEqual(historyListChange(gates, [gates[2], { ...gates[0], slabs_down: 2 }, gates[1]]), {
        summary: '3 rows → 3 rows · 1 changed · order changed',
        rows: [{ label: 'Changed row · staff_class rso · head_slug diamond · gate_metric store_total_sale', lines: ['slabs_down 1 → 2'] }],
        more: null,
    });
});

test('OB-28 lists: when many rows changed the first twelve are spelt out and the rest are counted', () => {
    const tag = (id, rate) => jsonb({ staff_class: 'rso', main_category: 'DIAMOND JEWELLERY', tag_id: String(id), rate, rate_type: 'flat', note: null });
    const tags = (count, rate) => Array.from({ length: count }, (_, index) => tag(70000 + index, rate));

    const many = historyListChange(tags(30, '200.00'), tags(30, '250.00'));
    assert.equal(many.summary, '30 rows → 30 rows · 30 changed', 'the count is of every row, spelt out or not');
    assert.equal(many.rows.length, 12);
    assert.deepEqual(many.rows[0], { label: 'Changed row · staff_class rso · main_category DIAMOND JEWELLERY · tag_id 70000', lines: ['rate 200.00 → 250.00'] });
    assert.equal(many.rows[11].label, 'Changed row · staff_class rso · main_category DIAMOND JEWELLERY · tag_id 70011', 'the first twelve, in the list’s order');
    assert.equal(many.more, 'and 18 more rows');
    /* One row past the limit is shown, not counted: "and 1 more" takes its room. */
    const thirteen = historyListChange(tags(13, '200.00'), tags(13, '250.00'));
    assert.equal(thirteen.rows.length, 13);
    assert.equal(thirteen.more, null);
    const fourteen = historyListChange(tags(14, '200.00'), tags(14, '250.00'));
    assert.equal(fourteen.rows.length, 12);
    assert.equal(fourteen.more, 'and 2 more rows');
    /* A whole list uploaded, a whole list cleared. */
    assert.deepEqual([historyListChange([], tags(40, '200.00'))].map(({ summary, rows, more }) => [summary, rows.length, more]),
        [['No rows → 40 rows · 40 added', 12, 'and 28 more rows']]);
    assert.deepEqual([historyListChange(tags(40, '200.00'), [])].map(({ summary, rows, more }) => [summary, rows.length, more]),
        [['40 rows → No rows · 40 removed', 12, 'and 28 more rows']]);
    /* Plain values are named in one line, the first twelve of them. */
    assert.deepEqual(historyListChange([], Array.from({ length: 30 }, (_, index) => 101 + index)), {
        summary: 'No rows → 30 rows · 30 added',
        rows: [{ label: 'Added', lines: ['101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112 · and 18 more'] }],
        more: null,
    });

    /* The fields of one row likewise: six, then a count; seven are all shown. */
    const param = (fields = {}) => jsonb({ param_key: 'total_sale', label: 'Total sale', section: 'Sales', measure: 'achievement_pct', source: 'targets',
        source_key: 'total_sale', target_value: '100.00', target_method: 'fixed', weightage: '40.00', is_active: true, ...fields });
    const seven = { label: 'Sale', section: 'Core', measure: 'value', source: 'manual', source_key: 'sale', weightage: '35.00', is_active: false };
    assert.deepEqual(historyListChange([param()], [param({ ...seven, target_value: '90.00', target_method: 'ratio' })]).rows, [{
        label: 'Changed row · param_key total_sale',
        lines: ['label Total sale → Sale', 'source targets → manual', 'measure achievement_pct → value', 'section Sales → Core',
            'is_active true → false', 'weightage 40.00 → 35.00', 'and 3 more fields'],
    }]);
    assert.deepEqual(historyListChange([param()], [param(seven)]).rows[0].lines, [
        'label Total sale → Sale', 'source targets → manual', 'measure achievement_pct → value', 'section Sales → Core',
        'is_active true → false', 'weightage 40.00 → 35.00', 'source_key total_sale → sale']);
});

test('OB-28 lists: a row that holds a breakdown is opened to the figure that moved, its own figures first', () => {
    /* A finalized payout row (readRsoPayoutState): the whole breakdown is one
       stored field. Printed whole it is two walls of JSON for every RSO. */
    const payout = (total, bill) => jsonb({
        rso_key: 'E:301', emp_code: '301', rso_name: 'ASHA-301', branch_id: 101, branch_code: 'CHK', total,
        breakdown: { base: total, heads: { diamond: { slab_pay: 3200, gates: [] }, kitty_bill: bill }, showrooms: [{ code: 'CHK' }] },
    });
    const before = [payout('3725.00', { bills: 1, total: 25, pay: { gold_plain: 25 }, list: [{ invno: '1024', amount: 25 }] })];
    const after = [payout('3712.50', { bills: 1, total: 12.5, pay: { gold_plain: 12.5 }, list: [{ invno: '1024', amount: 12.5, rate: 25, rsos: 2 }] })];
    assert.deepEqual(historyListChange(before, after), {
        summary: '1 row → 1 row · 1 changed',
        rows: [{
            /* A person is named by their key and the name stored beside it. */
            label: 'Changed row · rso_key E:301 · rso_name ASHA-301',
            lines: [
                'total 3725.00 → 3712.50',
                'breakdown.base 3725.00 → 3712.50',
                /* A list inside a row is its counts: its rows are a level too deep for a line. */
                'breakdown.heads.kitty_bill.list 1 row → 1 row · 1 changed',
                'breakdown.heads.kitty_bill.total 25 → 12.5',
                'breakdown.heads.kitty_bill.pay.gold_plain 25 → 12.5',
            ],
        }],
        more: null,
    });
    /* The same row added: what it holds, top-level figures first, a nested
       list as its count, and the rest counted. Never the breakdown as JSON. */
    assert.deepEqual(historyListChange([], after).rows, [{
        label: 'Added row · rso_key E:301 · rso_name ASHA-301',
        lines: ['total 3712.50 · emp_code 301 · branch_id 101 · branch_code CHK · breakdown.base 3712.50 · breakdown.showrooms 1 row · and 6 more fields'],
    }]);
    assert.doesNotMatch(JSON.stringify(historyListChange([], after)), /\{\\"|\[object/);
});

test('OB-28 lists: a list of plain values names what was added and what was removed', () => {
    assert.deepEqual(historyListChange([101, 103], [101, 102]), {
        summary: '2 rows → 2 rows · 1 added · 1 removed',
        rows: [{ label: 'Added', lines: ['102'] }, { label: 'Removed', lines: ['103'] }],
        more: null,
    });
    assert.deepEqual(historyListChange(['QA1|7'], ['QA1|7', 'QA2|9', 'QA2|11']), {
        summary: '1 row → 3 rows · 2 added', rows: [{ label: 'Added', lines: ['QA2|9, QA2|11'] }], more: null,
    });
    /* An employee's showrooms beside a scalar field of the same event. */
    assert.deepEqual(historyChanges({ action: 'update', before_state: { role: 'manager', branch_ids: [101, 103] }, after_state: { role: 'branch_manager', branch_ids: [101, 102] } }), [
        { field: 'role', text: 'manager → branch_manager', list: null },
        { field: 'branch_ids', text: '2 rows → 2 rows · 1 added · 1 removed',
            list: { summary: '2 rows → 2 rows · 1 added · 1 removed', rows: [{ label: 'Added', lines: ['102'] }, { label: 'Removed', lines: ['103'] }], more: null } },
    ]);
});

test('OB-28 lists: rows that store no identity are compared and named by their place', () => {
    /* The scorecard payout bands (targets.service.js SCORING_ROW_READS) are
       two figures and no key. */
    const bands = [{ up_to_pct: '50.00', payout_pct: '0.00' }, { up_to_pct: '80.00', payout_pct: '50.00' }, { up_to_pct: null, payout_pct: '100.00' }].map(jsonb);
    assert.deepEqual(historyListChange(bands, bands.map((band, index) => (index === 1 ? { ...band, payout_pct: '60.00' } : band))), {
        summary: '3 rows → 3 rows · 1 changed',
        /* Its place, and the figure of it that did not change, so the place is not all there is to go on. */
        rows: [{ label: 'Changed row 2 · up_to_pct 80.00', lines: ['payout_pct 50.00 → 60.00'] }],
        more: null,
    });
    /* A band added in the middle is one added row: the bands under it are
       identical rows that stand one lower, not changed rows. */
    const wider = [bands[0], jsonb({ up_to_pct: '70.00', payout_pct: '40.00' }), bands[1], bands[2]];
    assert.deepEqual(historyListChange(bands, wider), {
        summary: '3 rows → 4 rows · 1 added',
        rows: [{ label: 'Added row 2', lines: ['up_to_pct 70.00 · payout_pct 40.00'] }],
        more: null,
    });
    /* A removed row's place is the place it held before. */
    assert.deepEqual(historyListChange(wider, bands).rows, [{ label: 'Removed row 2', lines: ['up_to_pct 70.00 · payout_pct 40.00'] }]);
    /* Two rows that differ only in the ORDER of their stored keys have no
       field to name. PostgreSQL never returns that, but it must not read as a
       change with nothing in it: both rows are printed. */
    assert.deepEqual(historyListChange([{ a: 1, b: 2 }], [{ b: 2, a: 1 }]).rows[0].lines, ['{"a":1,"b":2} → {"b":2,"a":1}']);
});

test('OB-28 lists: of two rows stored under one identity, the one that changed least is the earlier self', () => {
    /* Two Down gates on the same measure. The stricter one is removed and the
       other edited: taken in order that would read "the first gate changed
       from 80 to 60, the second was removed". */
    const strict = gate('diamond', 'store_total_sale', '80.00');
    const lenient = gate('diamond', 'store_total_sale', '60.00', { slabs_down: 2 });
    assert.deepEqual(historyListChange([strict, lenient], [{ ...lenient, slabs_down: 3 }]), {
        summary: '2 rows → 1 row · 1 changed · 1 removed',
        rows: [
            { label: 'Removed row · staff_class rso · head_slug diamond · gate_metric store_total_sale', lines: ['direction down · slabs_down 1 · threshold_pct 80.00'] },
            { label: 'Changed row · staff_class rso · head_slug diamond · gate_metric store_total_sale', lines: ['slabs_down 2 → 3'] },
        ],
        more: null,
    });

    /* That weighing is every row against every row, so it is for the handful
       of rows that really do share an identity. A long list under one identity
       (2,000 rows would be four million comparisons on the screen's own
       thread) is paired in order instead. Here every row's `a` is in the
       mirror place afterwards: ten rows find the row with their own `a`,
       forty are taken as they come. */
    const crossed = (count) => historyListChange(
        Array.from({ length: count }, (_, index) => ({ staff_class: 'rso', a: index, b: 0 })),
        Array.from({ length: count }, (_, index) => ({ staff_class: 'rso', a: count - 1 - index, b: 1 })),
    );
    assert.equal(crossed(10).summary, '10 rows → 10 rows · 10 changed');
    assert.deepEqual(crossed(10).rows[0], { label: 'Changed row · staff_class rso', lines: ['b 0 → 1'] });
    assert.equal(crossed(40).summary, '40 rows → 40 rows · 40 changed');
    assert.deepEqual(crossed(40).rows[0], { label: 'Changed row · staff_class rso', lines: ['a 0 → 39', 'b 0 → 1'] });
});

test('OB-28 lists: a list on one side only, and every value that is not a list, keeps its text exactly', () => {
    assert.equal(historyListChange(undefined, [1]), null);
    assert.equal(historyListChange([1], null), null);
    assert.equal(historyListChange({ a: 1 }, { a: 2 }), null, 'an object is not a list');
    assert.equal(historyListChange('a', 'b'), null);

    /* A create has no before state and a delete no after state: the list is
       its count and its first rows, as it was. */
    const rows = [{ branch_id: 101 }, { branch_id: 102 }, { branch_id: 103 }];
    assert.deepEqual(historyChanges({ action: 'create', before_state: null, after_state: { store_targets: rows } }), [
        { field: 'store_targets', text: 'Not recorded → 3 rows: {"branch_id":101}, {"branch_id":102} · and 1 more', list: null }]);
    assert.deepEqual(historyChanges({ action: 'delete', before_state: { store_targets: rows }, after_state: null }), [
        { field: 'store_targets', text: '3 rows: {"branch_id":101}, {"branch_id":102} · and 1 more → Not recorded', list: null }]);
    assert.deepEqual(historyChanges({ action: 'update', before_state: { scope_branch_ids: null }, after_state: { scope_branch_ids: [101] } }), [
        { field: 'scope_branch_ids', text: 'Not recorded → 1 row: 101', list: null }]);

    /* The Kitty on bill rule is an OBJECT inside the settings object (spec
       2.1: targets.incentive_settings.kitty_bill), not a list. A change of one
       amount inside it reads as the two stored values, as every object does. */
    const RULE = { enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', 'gold_plain+diamond': 'gold_plain' }, others_as: 'ignore' };
    const settings = (kittyBill) => ({ kitty_basis: 'gross', kitty_periods_count: 1, kitty_bill: kittyBill });
    const ruleChange = { action: 'update', before_state: { settings: settings(RULE) }, after_state: { settings: settings({ ...RULE, amount_diamond: 150 }) } };
    assert.deepEqual(historyChanges(ruleChange), [{
        field: 'settings',
        text: `${JSON.stringify(settings(RULE))} → ${JSON.stringify(settings({ ...RULE, amount_diamond: 150 }))}`,
        list: null,
    }]);
    assert.equal(historyChanges(ruleChange)[0].text,
        `${historyValueText(ruleChange.before_state.settings)} → ${historyValueText(ruleChange.after_state.settings)}`);
    /* The rule switched on for the first time: none before, an object after. */
    assert.deepEqual(historyChanges({ action: 'update', before_state: { kitty_bill: null }, after_state: { kitty_bill: { enabled: true } } }), [
        { field: 'kitty_bill', text: 'Not recorded → {"enabled":true}', list: null }]);

    /* Scalars, 0, false and an empty value: unchanged. */
    assert.deepEqual(historyChanges({ action: 'update', before_state: { is_active: true, location: '', tier: 0 }, after_state: { is_active: false, location: 'New Street', tier: 1 } }), [
        { field: 'is_active', text: 'true → false', list: null },
        { field: 'location', text: 'Not recorded → New Street', list: null },
        { field: 'tier', text: '0 → 1', list: null },
    ]);
    /* The one line of every field is the old text wherever no list is involved. */
    for (const change of historyChangedFields(ruleChange)) {
        assert.equal(historyChanges(ruleChange).find((entry) => entry.field === change.field).text,
            `${historyValueText(change.before)} → ${historyValueText(change.after)}`);
    }
});

test('OB-28 lists: a list that did not change is not reported, and an event is read list by list', () => {
    const gates = [gate('diamond', 'store_total_sale', '80.00')];
    const event = {
        action: 'update',
        before_state: { period_month: '2026-10', staff_class: 'rso', gates, slabs: [slab('diamond', 1, '0.00000000', '0.25000000')], special_tags: [] },
        after_state: { period_month: '2026-10', staff_class: 'rso', gates: [...gates], slabs: [slab('diamond', 1, '0.00000000', '0.30000000')], special_tags: [] },
    };
    assert.deepEqual(historyChanges(event).map((change) => change.field), ['slabs'], 'the gates and the empty tag list are not there at all');
    assert.equal(historySummary(event), 'slabs');
    assert.deepEqual(historyChanges(event)[0], {
        field: 'slabs',
        text: '1 row → 1 row · 1 changed',
        list: { summary: '1 row → 1 row · 1 changed', rows: [{ label: 'Changed row · head_slug diamond · tier 1', lines: ['rate 0.25000000 → 0.30000000'] }], more: null },
    });
    /* Asked about two identical lists directly: the counts, and no row. */
    assert.deepEqual(historyListChange(gates, [...gates]), { summary: '1 row → 1 row', rows: [], more: null });
    assert.deepEqual(historyListChange([], []), { summary: 'No rows → No rows', rows: [], more: null });
    assert.deepEqual(historyChanges({ action: 'lock' }), []);
    assert.deepEqual(historyChanges(null), []);
});

test('OB-28 lists: the other screens’ lists read by the keys their rows are stored under', () => {
    /* Every key a row is named by is a column a state reader stores. */
    const writers = ['targets.service.js', 'kittyStorage.service.js']
        .map((file) => fs.readFileSync(new URL(`../../backend/src/services/${file}`, import.meta.url), 'utf8')).join('\n');
    for (const key of HISTORY_ROW_KEY_FIELDS) assert.match(writers, new RegExp(String.raw`\b${key}\b`), `${key} is a stored column`);

    /* Showroom targets (readStoreTargetsState): one target raised, one tier added. */
    const storeTarget = (branch, tier, param, value) => jsonb({ branch_id: branch, head_slug: 'sale', tier, method: 'absolute', param, resolved_value: value, note: null });
    assert.deepEqual(historyListChange(
        [storeTarget(101, 1, '10000000.0000', '10000000.00'), storeTarget(102, 1, '5000000.0000', '5000000.00')],
        [storeTarget(101, 1, '12000000.0000', '12000000.00'), storeTarget(101, 2, '15000000.0000', '15000000.00'), storeTarget(102, 1, '5000000.0000', '5000000.00')],
    ), {
        summary: '2 rows → 3 rows · 1 changed · 1 added',
        rows: [
            { label: 'Changed row · branch_id 101 · head_slug sale · tier 1', lines: ['param 10000000.0000 → 12000000.0000', 'resolved_value 10000000.00 → 12000000.00'] },
            { label: 'Added row · branch_id 101 · head_slug sale · tier 2', lines: ['param 15000000.0000 · method absolute · resolved_value 15000000.00'] },
        ],
        more: null,
    });

    /* RSO targets (readRsoTargetsState). An RSO is the same RSO in another
       showroom: on a person's row branch_id is a fact that changed, not a new
       row. A showroom-target row above is the opposite, and stays keyed by it. */
    const salary = (key, branch, name) => jsonb({ rso_key: key, branch_id: branch, rso_name: name, emp_code: key.slice(2), salary: '18000.00' });
    assert.deepEqual(historyListChange([salary('E:301', 101, 'ASHA-301'), salary('E:303', 102, 'MEENA-303')], [salary('E:301', 102, 'ASHA-301')]), {
        summary: '2 rows → 1 row · 1 changed · 1 removed',
        rows: [
            { label: 'Changed row · rso_key E:301 · rso_name ASHA-301', lines: ['branch_id 101 → 102'] },
            { label: 'Removed row · rso_key E:303 · rso_name MEENA-303', lines: ['salary 18000.00 · emp_code 303 · branch_id 102'] },
        ],
        more: null,
    });
    const rsoTarget = (key, multiple, value) => jsonb({ rso_key: key, head_slug: 'diamond', method: 'salary_multiple', multiple, param: null, resolved_value: value, note: null });
    assert.deepEqual(historyListChange([rsoTarget('E:301', '20.00', '360000.00')], [rsoTarget('E:301', '25.00', '450000.00')]).rows, [
        { label: 'Changed row · rso_key E:301 · head_slug diamond', lines: ['multiple 20.00 → 25.00', 'resolved_value 360000.00 → 450000.00'] }]);

    /* Scoring (scoringState): parameters by param_key, the switched-off
       showrooms as plain ids, a manual value by parameter and showroom. */
    const param = (key, weightage) => jsonb({ param_key: key, label: key, section: 'Sales', weightage, is_active: true });
    const manual = (value) => jsonb({ param_key: 'mystery_audit', branch_id: 101, value });
    assert.deepEqual(historyChanges({
        action: 'update',
        before_state: { period_month: '2026-10', staff_class: 'rso', params: [param('total_sale', '40.00'), param('diamond', '30.00')], showroom_off: [103], manual: [manual('8.00')] },
        after_state: { period_month: '2026-10', staff_class: 'rso', params: [param('total_sale', '35.00'), param('diamond', '35.00')], showroom_off: [103, 105], manual: [manual('9.00')] },
    }).map(({ field, text, list }) => ({ field, text, rows: list.rows })), [
        { field: 'params', text: '2 rows → 2 rows · 2 changed', rows: [
            { label: 'Changed row · param_key total_sale', lines: ['weightage 40.00 → 35.00'] },
            { label: 'Changed row · param_key diamond', lines: ['weightage 30.00 → 35.00'] }] },
        { field: 'showroom_off', text: '1 row → 2 rows · 1 added', rows: [{ label: 'Added', lines: ['105'] }] },
        { field: 'manual', text: '1 row → 1 row · 1 changed', rows: [{ label: 'Changed row · branch_id 101 · param_key mystery_audit', lines: ['value 8.00 → 9.00'] }] },
    ]);

    /* A staff class's slabs (staffIncentiveState) carry no basis and no note. */
    assert.deepEqual(historyListChange(
        [jsonb({ head_slug: 'sale', tier: 1, threshold_pct: '90.00000000', rate: '2000.00000000', rate_type: 'flat' })],
        [jsonb({ head_slug: 'sale', tier: 1, threshold_pct: '90.00000000', rate: '2500.00000000', rate_type: 'flat' })],
    ).rows, [{ label: 'Changed row · head_slug sale · tier 1', lines: ['rate 2000.00000000 → 2500.00000000'] }]);

    /* Kitty cut-offs (cutoffState): one override added, one changed. */
    assert.deepEqual(historyListChange(
        [{ scheme_name: 'GOLD PLUS', prematured_inst_no: 8 }],
        [{ scheme_name: 'DIAMOND DELIGHT', prematured_inst_no: 10 }, { scheme_name: 'GOLD PLUS', prematured_inst_no: 9 }],
    ).rows, [
        { label: 'Added row · scheme_name DIAMOND DELIGHT', lines: ['prematured_inst_no 10'] },
        { label: 'Changed row · scheme_name GOLD PLUS', lines: ['prematured_inst_no 8 → 9'] },
    ]);
});

test('OB-28 lists: the panel keeps one line in the fact and spells the rows out under the facts', () => {
    const panel = read('src/pages/org/EntityHistoryPanel.jsx');
    assert.match(panel, /const changes = historyChanges\(row\);/);
    assert.match(panel, /changes\.map\(\(change\) => \(\{ k: change\.field, v: change\.text \}\)\)/,
        'every changed field is still one fact, under its stored key');
    /* The rows go under the facts, at the card's width: a fact is one narrow
       cell of a grid, where a before and after would wrap into a ribbon. */
    assert.match(panel, /const lists = changes\.filter\(\(change\) => change\.list\?\.rows\.length\);/);
    assert.match(panel, /detail: lists\.length \? listChanges\(lists\) : null,/, 'an event with no list change adds nothing under its facts');
    assert.match(panel, /data-history-list=\{field\}/, 'each list is found by its stored key');
    assert.match(panel, /<strong>What changed in \{field\}<\/strong>/);
    assert.match(panel, /<span className="ax-muted">\{entry\.label\}<\/span>/);
    assert.match(panel, /\{entry\.lines\.map\(\(line, at\) => <span key=\{at\}>\{line\}<\/span>\)\}/);
    assert.match(panel, /\{list\.more \? <span className="ax-muted">\{list\.more\}<\/span> : null\}/, 'the rows not spelt out are counted on the screen too');
    /* The wording is the model's, where it is tested: the panel prints. */
    assert.doesNotMatch(panel.replace(/\/\*[\s\S]*?\*\//g, ''), /historyValueText|historyListChange|JSON\.stringify/);
    assert.doesNotMatch(panel, /<table|<tbody|<tr[\s>]/, 'still no hand-rolled table');
});

/* The panel itself, drawn. It is bundled in memory with the repo's own esbuild
   and rendered on the server, the way rso-incentive-model.test.mjs draws its
   page: nothing is written to disk and no browser or Vite server starts. The
   query, the session and the API client are stand-ins; RecordList, Pager and
   the rest are the real ones. RecordList keeps every card's body in the
   document (it is closed by CSS), so the markup holds what an opened card
   shows. The browser twin still owns layout, paging and the open/close. */
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY_STAND_INS = {
    '/src/hooks/useApiQuery.js': 'export const useApiQuery = () => ({ data: globalThis.__historyPanel.reply, loading: false, error: null, refetch() {} });',
    '/src/context/AuthContext.jsx': 'export const useAuth = () => ({ user: globalThis.__historyPanel.user });',
    '/src/api/org.js': 'export const orgApi = {};',
};
let historyPanelBundle;
const loadHistoryPanel = () => (historyPanelBundle ||= (async () => {
    const built = await createRequire(import.meta.url)('esbuild').build({
        stdin: {
            contents: `
                import { createElement } from 'react';
                import { renderToStaticMarkup } from 'react-dom/server';
                import { EntityHistoryPanel } from './src/pages/org/EntityHistoryPanel.jsx';
                export const draw = (props) => renderToStaticMarkup(createElement(EntityHistoryPanel, props));`,
            resolveDir: webRoot,
            loader: 'jsx',
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
        jsx: 'automatic',
        loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
        /* react-dom/server's CommonJS build requires Node built-ins at run time. */
        banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(webRoot, 'package.json')).href)});` },
        plugins: [{
            name: 'history-panel-stand-ins',
            setup(build) {
                build.onResolve({ filter: /.*/ }, (args) => {
                    if (!args.importer || args.namespace === 'stand-in' || !args.path.startsWith('.')) return null;
                    const file = path.resolve(args.resolveDir, args.path).replace(/\\/g, '/');
                    const name = Object.keys(HISTORY_STAND_INS).find((key) => file.endsWith(key));
                    return name ? { path: name, namespace: 'stand-in' } : null;
                });
                build.onLoad({ filter: /.*/, namespace: 'stand-in' }, (args) => ({ contents: HISTORY_STAND_INS[args.path], loader: 'js', resolveDir: webRoot }));
            },
        }],
        logLevel: 'silent',
    });
    return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
})());
/** The cards of a trail of `events`, as markup, as `role` sees `entityType`. */
const drawHistory = async (events, { role = 'super_admin', entityType = 'incentive_config' } = {}) => {
    const { draw } = await loadHistoryPanel();
    globalThis.__historyPanel = {
        user: { role },
        reply: {
            data: events.map((event, index) => ({
                id: 900 - index, entity_type: entityType, entity_id: 555, actor_type: 'admin', actor_id: 3, actor_name: 'Synthetic Admin',
                actor_role: 'super_admin', reason: null, source_ref: 'PUT /api/targets/incentive', created_at: '2026-10-09T08:30:00.000Z', ...event,
            })),
            pagination: { page: 1, perPage: 50, total: events.length, pages: 1 },
        },
    };
    /* defaultOpen: a closed panel draws only its toggle (and asks for nothing). */
    const html = draw({ entityType, entityId: 555, recordLabel: 'this month’s incentive scheme', defaultOpen: true });
    return { html, cards: html.split('<div class="ax-list-card"').slice(1) };
};
const factOf = (card, key) => new RegExp(`<div class="ax-list-fact-k">${key}</div><div class="ax-list-fact-v">([^<]*)</div>`).exec(card)?.[1];

test('OB-28 lists, drawn: the fact keeps one line and the rows are spelt out under the facts of that card only', async () => {
    const gates = [gate('diamond', 'store_total_sale', '80.00'), gate('kitty', 'collection', '75.00')];
    const { html, cards } = await drawHistory([
        { action: 'update',
            before_state: { period_month: '2026-10', staff_class: 'rso', settings: { kitty_basis: 'gross' }, gates,
                slabs: [slab('diamond', 1, '0.00000000', '0.25000000'), slab('diamond', 2, '10.00000000', '0.80000000')] },
            after_state: { period_month: '2026-10', staff_class: 'rso', settings: { kitty_basis: 'net_after_refund' }, gates: [gates[1], gates[0]],
                slabs: [slab('diamond', 1, '0.00000000', '0.25000000'), slab('diamond', 2, '9.00000000', '0.40000000'), slab('diamond', 3, '10.00000000', '0.80000000')] } },
        /* The Target row of the browser twin (org-history.browser.mjs schemeEvents). */
        { action: 'update',
            before_state: { period_month: '2026-09', part: 'store_targets', branch_ids: [101, 102], store_targets: [{ head_slug: 'sale', tier: 1, resolved_value: 100 }] },
            after_state: { period_month: '2026-09', part: 'store_targets', branch_ids: [101, 102], store_targets: [{ head_slug: 'sale', tier: 1, resolved_value: 200 }] } },
        /* A flat Organisation record. */
        { action: 'deactivate', before_state: { code: 'QA1', is_active: true }, after_state: { code: 'QA1', is_active: false } },
    ]);
    assert.equal(cards.length, 3);

    /* Every changed field is one fact under its stored key: a list is its two
       row counts and what happened to its rows; anything else is as it was. */
    assert.equal(factOf(cards[0], 'slabs'), '2 rows → 3 rows · 1 changed · 1 added');
    assert.equal(factOf(cards[0], 'gates'), '2 rows → 2 rows · same rows in a different order');
    assert.equal(factOf(cards[0], 'settings'), '{&quot;kitty_basis&quot;:&quot;gross&quot;} → {&quot;kitty_basis&quot;:&quot;net_after_refund&quot;}');
    assert.equal(factOf(cards[0], 'Record'), 'period_month 2026-10 · staff_class rso');
    /* Under the facts: the rows of the list that has rows to spell out. The
       reordered gates have none, and the settings object is not a list. */
    assert.ok(cards[0].includes('<div class="ax-list-detail"><div class="ax-stack ax-list-fact-v" style="gap:var(--space-4)">'
        + '<div class="ax-stack" style="gap:var(--space-3)" data-history-list="slabs"><strong>What changed in slabs</strong>'
        + '<div class="ax-stack"><span class="ax-muted">Changed row · head_slug diamond · tier 2</span>'
        + '<span>rate 0.80000000 → 0.40000000</span><span>threshold_pct 10.00000000 → 9.00000000</span></div>'
        + '<div class="ax-stack"><span class="ax-muted">Added row · head_slug diamond · tier 3</span>'
        + '<span>rate 0.80000000 · basis own_target · rate_type pct · threshold_pct 10.00000000</span></div>'
        + '</div></div></div>'), cards[0]);
    assert.equal(cards[0].split('data-history-list=').length - 1, 1, 'one list is spelt out: neither the gates nor the settings');

    /* What the browser twin's Target card now holds. */
    assert.equal(factOf(cards[1], 'store_targets'), '1 row → 1 row · 1 changed');
    assert.ok(cards[1].includes('data-history-list="store_targets"><strong>What changed in store_targets</strong>'
        + '<div class="ax-stack"><span class="ax-muted">Changed row · head_slug sale · tier 1</span><span>resolved_value 100 → 200</span></div></div>'), cards[1]);

    /* A record with no list is exactly the card it was: no block under its facts. */
    assert.equal(factOf(cards[2], 'is_active'), 'true → false');
    assert.doesNotMatch(cards[2], /ax-list-detail|data-history-list/);

    assert.doesNotMatch(html, /undefined|NaN|\[object/);
    /* Many rows: twelve drawn, the rest counted on the card. */
    const tags = (rate) => Array.from({ length: 30 }, (_, index) => jsonb({ staff_class: 'rso', main_category: 'DIAMOND JEWELLERY', tag_id: String(70000 + index), rate, rate_type: 'flat', note: null }));
    const many = (await drawHistory([{ action: 'update', before_state: { special_tags: tags('200.00') }, after_state: { special_tags: tags('250.00') } }])).cards[0];
    assert.equal(factOf(many, 'special_tags'), '30 rows → 30 rows · 30 changed');
    assert.equal(many.split('<span class="ax-muted">Changed row · ').length - 1, 12);
    assert.ok(many.includes('<span>rate 200.00 → 250.00</span></div><span class="ax-muted">and 18 more rows</span></div>'), many.slice(-400));

    /* The panel still only narrows a screen: an admin gets nothing on an admin account. */
    assert.equal((await drawHistory([], { role: 'admin', entityType: 'admin' })).html, '');
    assert.equal((await drawHistory([], { role: 'branch_manager' })).html, '');
});

test('owner 16-Oct-2026: an undone finalize reads "Finalize undone"; every other action reads as stored', () => {
    assert.equal(historyAction({ action: 'unfinalize' }), 'Finalize undone');
    for (const action of ['create', 'update', 'delete', 'deactivate', 'lock', 'unlock', 'copy', 'finalize']) {
        assert.equal(historyAction({ action }), action, `${action} is printed as stored`);
    }
    assert.deepEqual(HISTORY_ACTION_WORDS, { unfinalize: 'Finalize undone' });
    /* An action the panel does not know is still printed as stored, and none at all is a fact, not a blank. */
    assert.equal(historyAction({ action: 'archive' }), 'archive');
    assert.equal(historyAction({ action: 'toString' }), 'toString');
    for (const missing of [{}, { action: '' }, { action: '  ' }, { action: null }, null, undefined]) assert.equal(historyAction(missing), NOT_AVAILABLE);
    /* What it did: the snapshot (its run stamp and its payout rows) was removed, as a delete reads. */
    assert.equal(historySummary({ action: 'unfinalize',
        before_state: { period_month: '2026-10', part: 'staff_payout_snapshot', staff_class: 'store_manager', run: { grand_total: '8080.00' }, payouts: [{ subject_key: 'store_manager:QA-9' }] },
        after_state: { period_month: '2026-10', part: 'staff_payout_snapshot', staff_class: 'store_manager', run: null, payouts: [] } }), 'Removed: run, payouts');
    assert.equal(historySummary({ action: 'finalize', before_state: { run: null, payouts: [] }, after_state: { run: { grand_total: '1' }, payouts: [] } }), 'run',
        'a finalize reads as it did');
    const panel = read('src/pages/org/EntityHistoryPanel.jsx');
    assert.match(panel, /meta: historyAction\(row\),/, 'the card head prints the action through the model');
});

test('owner 16-Oct-2026, drawn: an undone Showroom Manager finalize names its record, its reason and every figure it removed', async () => {
    const run = jsonb({ finalized_at: '2026-10-09T04:18:00.000Z', finalized_by: 'admin@example.invalid', grand_total: '8080.00' });
    const managerRow = jsonb({ subject_key: 'store_manager:QA-9', emp_code: 'QA-9', name: 'Synthetic QA-9', branch_id: 1, branch_code: 'QA1', total: '8080.00',
        breakdown: { v: 2, heads: { sale: { total: 5000 } } } });
    /* As the writer stores it (backend targets.service.js runUnfinalize): before is the whole snapshot, after the state left. */
    const state = (rest) => jsonb({ period_month: '2026-10', part: 'staff_payout_snapshot', staff_class: 'store_manager', ...rest });
    const { html, cards } = await drawHistory([
        { action: 'unfinalize', reason: 'Finalized by mistake', source_ref: 'POST /api/targets/incentive-unfinalize',
            before_state: state({ run, payouts: [managerRow] }), after_state: state({ run: null, payouts: [] }) },
        { action: 'finalize', source_ref: 'POST /api/targets/incentive-finalize',
            before_state: state({ run: null, payouts: [] }), after_state: state({ run, payouts: [managerRow] }) },
    ]);
    assert.equal(cards.length, 2);
    assert.match(cards[0], /<span class="ax-list-meta">Finalize undone<\/span>/);
    assert.match(cards[1], /<span class="ax-list-meta">finalize<\/span>/, 'the finalize before it reads as stored');
    assert.equal(factOf(cards[0], 'Record'), 'period_month 2026-10 · part staff_payout_snapshot · staff_class store_manager');
    assert.equal(factOf(cards[0], 'Reason'), 'Finalized by mistake');
    assert.equal(factOf(cards[0], 'Source'), 'POST /api/targets/incentive-unfinalize');
    assert.equal(factOf(cards[0], 'payouts'), '1 row → No rows · 1 removed');
    assert.ok(cards[0].includes('Removed: run, payouts'), cards[0]);
    /* The removed figures stay on the screen: the run stamp, and the person's row with its total. */
    assert.equal(factOf(cards[0], 'run'), '{&quot;grand_total&quot;:&quot;8080.00&quot;,&quot;finalized_at&quot;:&quot;2026-10-09T04:18:00.000Z&quot;,'
        + '&quot;finalized_by&quot;:&quot;admin@example.invalid&quot;} → Not recorded');
    assert.ok(cards[0].includes('<span class="ax-muted">Removed row · subject_key store_manager:QA-9 · name Synthetic QA-9</span>'), cards[0]);
    assert.ok(cards[0].includes('<span>total 8080.00 · emp_code QA-9 · branch_id 1 · branch_code QA1 · breakdown.v 2 · breakdown.heads.sale.total 5000</span>'), cards[0]);
    assert.doesNotMatch(html, /undefined|NaN|\[object|>unfinalize</);
});

test('OB-28: a record id the endpoint would refuse means no panel at all', () => {
    assert.equal(historyEntityId(101), 101);
    assert.equal(historyEntityId('101'), 101);
    for (const bad of [0, -1, 1.5, '', ' ', 'abc', '1a', null, undefined, {}, [], NaN]) {
        assert.equal(historyEntityId(bad), null, `${JSON.stringify(bad)} is not a record`);
    }
    /* Kitty cut-offs are audited against year*100+month, as the writer stores
       them (backend/src/services/kittyStorage.service.js). */
    assert.equal(kittyCutoffEntityId('2026-09'), 202609);
    assert.equal(kittyCutoffEntityId('2026-12'), 202612);
    for (const bad of ['2026-13', '2026-00', '2026', '2026-9', '', null, undefined, '2026-09-01']) {
        assert.equal(kittyCutoffEntityId(bad), null, `${JSON.stringify(bad)} is not a cut-off month`);
    }
});

test('OB-28: the rendered twin exists and stays read-only', () => {
    const fixture = read('test/org-history.browser.mjs');
    assert.match(fixture, /clearStaleFailure\(output, 'org-history-failure\.png'\)/, 'U015: no stale failure screenshot');
    assert.match(fixture, /answerLiveEvents\(route\)/, 'the realtime ticket is the one allowed write');
    assert.match(fixture, /report\.unexpectedWrites\.push\(\{ method: req\.method\(\), endpoint \}\)/);
    assert.match(fixture, /assert\.deepEqual\(report\.unexpectedWrites, \[\]/, 'and any other write fails the run');
    /* The anvatrix Pager pages at a fixed 50, so the trail carries 51 events to
       reach a second page (it was 18 at the old smaller page size). */
    assert.match(fixture, /const EVENT_TOTAL = 51;/, 'it pages 51 events at a fixed 50');
    assert.match(fixture, /Records: \$\{EVENT_TOTAL\}/, 'and reads that total off the pager');
    assert.match(fixture, /No recorded changes/, 'it proves the empty state');
    assert.match(fixture, /Synthetic change history unavailable/, 'and the error state');
    assert.match(fixture, /an admin gets NO history panel on an admin account/, 'and that the scope is never widened');
    assert.match(fixture, /reopening the panel re-reads the trail instead of serving the 60-second cache/,
        'and that a reopened panel goes back to the endpoint');
    assert.match(fixture, /two records sharing one scheme id never read identically/,
        'and that a shared scheme id names each record it holds');
});


/* ── Batches 16/17 (22-Sep-2026): the account ladder, with `greeter` ──── */

test('Account ladder: nobody creates or edits their own role or above — greeter included', () => {
    /* The owner approved the ladder super_admin > admin > branch_manager >
       manager > floor_manager > user. The Cursor rebuild added `greeter`
       (the floor greeter, /floor) as a creatable role on every rung that can
       create `user`. Whether greeter belongs on the ladder at all is the
       owner's call; what this test pins is that adding it cannot break the
       ladder: it sits at the bottom next to `user`, creates nobody, and is
       never a showroom rung that may see or edit accounts. */
    // other_staff (owner 1-Oct-2026) sits at the bottom with user and greeter.
    const RANK = { super_admin: 0, admin: 1, branch_manager: 2, manager: 3, floor_manager: 4, user: 5, greeter: 5, other_staff: 5, inventory: 5 };
    for (const [creator, creatable] of Object.entries(ACCOUNT_CREATE_LADDER)) {
        for (const role of creatable) {
            assert.ok(role in RANK, `${role} has a known place on the ladder`);
            if (creator === 'super_admin') continue; // the owner's own rung creates every role
            assert.ok(RANK[role] > RANK[creator], `${creator} may not create ${role} (its own role or above)`);
        }
        assert.equal(creatable.includes('vendor'), false, 'vendor logins are never offered here');
    }
    assert.deepEqual(rolesCreatableBy({ role: 'greeter' }), [], 'a greeter creates nobody');
    assert.deepEqual(rolesCreatableBy({ role: 'user' }), [], 'nor does a user');
    assert.deepEqual(rolesCreatableBy({ role: 'other_staff' }), [], 'nor does Other Staff');
    assert.equal(isShowroomAccountRole({ role: 'greeter' }), false, 'a greeter never sees the Users list');
    assert.deepEqual([...SHOWROOM_ACCOUNT_ROLES].sort(), ['branch_manager', 'floor_manager', 'manager']);

    /* The server's ladder is the authority; the screen may not offer more. */
    const backend = fs.readFileSync(new URL('../../backend/src/services/user.service.js', import.meta.url), 'utf8');
    const block = /export const ACCOUNT_CREATE_LADDER = Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(backend)[1];
    for (const [creator, creatable] of Object.entries(ACCOUNT_CREATE_LADDER)) {
        const line = new RegExp(String.raw`\b${creator}:\s*Object\.freeze\(\[([^\]]*)\]`).exec(block);
        assert.ok(line, `the server ladder has a ${creator} rung`);
        const server = line[1].split(',').map((t) => t.trim().replace(/'/g, '')).filter((r) => r && r !== 'vendor');
        assert.deepEqual([...creatable].sort(), server.sort(), `${creator}: screen offers exactly the server's rung`);
    }

    /* Edit follows create, inside the actor's own showrooms only. */
    const employee = (role, branchIds = [101]) => ({ account_type: 'employee', role, branch_ids: branchIds });
    const actors = {
        branch_manager: { role: 'branch_manager', branch_ids: [101] },
        manager: { role: 'manager', branch_ids: [101] },
        floor_manager: { role: 'floor_manager', branch_ids: [101] },
    };
    for (const [role, actor] of Object.entries(actors)) {
        for (const target of Object.keys(RANK)) {
            /* Owner 1-Oct-2026: Branch Manager and Manager add Other Staff; a
               Floor Manager does not, so cannot edit one either. */
            const expected = RANK[target] > RANK[role] && target !== 'inventory'
                && !(role === 'floor_manager' && target === 'other_staff');
            assert.equal(canEditAccount(actor, employee(target)), expected, `${role} editing a ${target}: ${expected}`);
            assert.equal(canEditAccount(actor, employee(target, [101, 102])), false,
                `${role} may not edit a ${target} who also works in a showroom it cannot see`);
        }
        assert.equal(canEditAccount(actor, { account_type: 'admin', role: 'admin', branch_ids: [101] }), false,
            'a head-office account is never editable from a showroom rung');
        const offered = userRoleOptions(actor).map((option) => option.value);
        assert.ok(!offered.includes(role) && !offered.some((r) => RANK[r] <= RANK[role]),
            `${role} is offered only roles below its own: ${offered.join(', ')}`);
    }
    assert.equal(canEditAccount({ role: 'greeter', branch_ids: [101] }, employee('user')), false, 'a greeter edits nobody');
});

test('Account list: showroom rungs never see head office and are never offered Delete', () => {
    const usersList = read('src/pages/org/UsersList.jsx');
    /* Every Delete button on the screen sits behind !scoped. */
    const deletes = usersList.match(/[^\n]*label="Delete"[^\n]*/g) || [];
    assert.ok(deletes.length >= 1, 'the screen has a Delete for administrators');
    for (const line of deletes) assert.match(line, /!scoped/, `Delete is gated on !scoped: ${line.trim()}`);
    assert.match(usersList, /head-office accounts, are never listed here/,
        'the showroom view says head-office accounts are not listed');
    /* The list itself is scoped by the server (listUsers keeps showroom rungs
       to employee accounts in their own showrooms); the screen never asks
       for admin accounts on a showroom rung. */
    assert.doesNotMatch(usersList.replace(/\/\*[\s\S]*?\*\//g, ''), /scoped[^\n]*account_type[^\n]*'admin'[^\n]*listUsers/);
});
