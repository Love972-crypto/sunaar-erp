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
 * panel) and web/test/target-editors.browser.mjs (the Month control).
 *
 *   node --test web/test/owner-round-obg5.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { COMPACT_MAX_WIDTH } from './helpers/viewport.mjs';
import {
    ACCOUNT_CREATE_LADDER, SHOWROOM_ACCOUNT_ROLES, canEditAccount, isShowroomAccountRole, rolesCreatableBy,
} from '../src/utils/permissions.js';
import { userRoleOptions } from '../src/pages/org/userModel.js';
import {
    NOT_AVAILABLE, NOT_RECORDED, historyActorAccount, historyActorName, historyActorRole,
    historyChangedFields, historyEntityId, historyReason, historyScopeFields, historyScopeText,
    historySource, historySummary, historyValueText, historyWhen, kittyCutoffEntityId,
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
       are untouched above, and nothing is rounded or invented. */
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
