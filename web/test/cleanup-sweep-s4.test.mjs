/* CLEANUP-SWEEP session 4 — the source half of this session's items.
 * Reads files only: nothing is written, no server and no browser starts.
 *   node --test web/test/cleanup-sweep-s4.test.mjs
 * It also runs under `npm test` in web/ with the other node suites.
 *
 * Items proved here:
 *   CLEANUP-R1-G7-FU5   CrmBreakdown states the OA-U093 Unavailable case with
 *                       an `unavailable` prop instead of rows=[] + emptyText.
 *   CLEANUP-R1-G8-FU2   ConfirmDialog takes an optional secondaryAction, and
 *                       Users / Admins offer U151's "Deactivate instead".
 *   CLEANUP-R1-G2-FU3   the order summary says "N ordered · C cancelled ·
 *                       S to supply", because `pieces` is only the remainder.
 *   CLEANUP-R2-G6-FU7   target-editors.browser.mjs resolves playwright the way
 *                       every other fixture does.
 *   CLEANUP-R2-G8-FU2   a failed Assign RSO save is a focused inline alert in
 *                       the drawer, not a toast.
 *   CLEANUP-R3-G2-FU4   both row-selection checkboxes are AppCheckbox.
 *   CLEANUP-R2-G7-FU6   RULEBOOK sections 3 and 4 describe the Pearl controls,
 *                       and only the history paragraph still says indigo.
 *   DESIGN-R2-G4-FU6    Icons.jsx has the canvas gift, and the occasion chip
 *                       uses it instead of a calendar.
 *   DESIGN-R1-G5-FU10   training-pages.css names no --emerald alias; the dead
 *                       BranchesList.css link in docs/redesign-branches.md is
 *                       unlinked and says where the styles went.
 *   DESIGN-R4-G4-FU2    the phone picker scrim carries the scrim token, not
 *                       the retired rgba() literal.
 *   OB-09 / DESIGN-R4-G4-FU1  the owner settled the open call on 20-Sep
 *                       (OWNER_DECISIONS batch 10: 'the phone picker gets a
 *                       scrim'), so the blanket `content: none !important`
 *                       suppression is now SCOPED and the /stock/norms
 *                       pickers are exempt. The FU2 premise below changed
 *                       with it: that scrim is no longer inert on phones.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const readDoc = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** CSS with comments stripped, so a token named in prose never passes a test. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** JSX with both comment forms stripped, for the same reason. */
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};

test('CLEANUP-R1-G8-FU2: ConfirmDialog takes an optional secondaryAction, and both directories offer "Deactivate instead"', () => {
    const dialog = read('src/components/ui/ConfirmDialog.jsx');
    assert.match(dialog, /secondaryAction = null,/, 'the prop defaults to none, so existing callers keep two buttons');
    const body = jsx(dialog);
    /* Rendered between Cancel and the confirm button, as a plain secondary. */
    const cancelAt = body.indexOf('{cancelLabel}');
    const secondaryAt = body.indexOf('{secondaryAction?.label && (');
    const confirmAt = body.indexOf('{confirmLabel}');
    assert.ok(cancelAt > 0 && secondaryAt > cancelAt && confirmAt > secondaryAt,
        'the optional control sits between Cancel and the confirm button');
    const block = body.slice(secondaryAt, confirmAt);
    assert.match(block, /variant="secondary"/, 'it never wears the confirm tone');
    assert.match(block, /disabled=\{busy \|\| secondaryAction\.disabled\}/, 'it is disabled while the dialog is busy');
    assert.match(block, /onClick=\{secondaryAction\.onClick\}/);

    for (const [file, self] of [['src/pages/org/UsersList.jsx', 'userKey(actor) !== userKey(rowAction.row)'],
        ['src/pages/org/AdminsList.jsx', '!isSelf(rowAction.row)']]) {
        const page = jsx(read(file));
        assert.match(page, /const deactivateInstead = rowAction\?\.type === 'delete' && rowAction\.row\.is_active === true/,
            `${file}: offered only on a delete of an active account`);
        assert.match(page, /label: 'Deactivate instead'/, `${file}: U151's label`);
        assert.match(page, /secondaryAction=\{deactivateInstead\}/, `${file}: handed to the row-action dialog`);
        assert.ok(page.includes(self), `${file}: never offered on the signed-in account`);
        /* It retargets the dialog at the existing status action; it writes nothing itself. */
        assert.match(page, /type: 'status'/, `${file}: it reuses the status action, so the change is still confirmed`);
        for (const guard of ['!actionUnavailable', '!actionChanged', '!listQ.refreshError', '!showingPrevious']) {
            assert.ok(page.includes(guard), `${file}: guarded by ${guard}`);
        }
    }
});

test('CLEANUP-R1-G7-FU5: CrmBreakdown has an explicit unavailable state, and the three pages that had it pass it', () => {
    const shared = read('src/pages/crm/components/CrmShared.jsx');
    assert.match(shared, /\n {4}unavailable = false,/, 'the prop exists and defaults to false');
    assert.match(shared, /unavailableText = 'Unavailable because the figures did not load\. Use Try again above\.'/,
        'OA-U093 wants a reason and a recovery, so there is a safe default');
    const body = jsx(shared);
    assert.match(body, /const showSearch = searchable && total > 0 && !unavailable;/,
        'no search box over figures that could not load');
    /* error → unavailable → rows → empty, in that order. */
    const branch = body.slice(body.indexOf('{error ? ('), body.indexOf('</SectionCard>'));
    const order = ['<CrmErrorBanner', ') : unavailable ? (', '<CrmBars', '{qx ?'].map((mark) => branch.indexOf(mark));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the Unavailable state is tested before the row list');
    assert.ok(order.every((at) => at >= 0), 'every branch is present');

    for (const file of ['src/pages/crm/GoogleReviews.jsx', 'src/pages/crm/CustomerReferences.jsx']) {
        const page = jsx(read(file));
        assert.match(page, /unavailable=\{overviewFailed\}/, `${file}: states it`);
        assert.match(page, /unavailableText=\{UNAVAILABLE_TEXT\}/, `${file}: with its own reason`);
        assert.doesNotMatch(page, /emptyText=\{overviewFailed \? UNAVAILABLE_TEXT/,
            `${file}: no CrmBreakdown implies Unavailable through emptyText any more`);
    }
    /* GoogleReviews has two of them; CustomerReferences one. */
    assert.equal((jsx(read('src/pages/crm/GoogleReviews.jsx')).match(/unavailable=\{overviewFailed\}/g) || []).length, 2);
});

test('CLEANUP-R2-G8-FU2: a failed Assign RSO save is a focused inline alert, not a toast', () => {
    const page = read('src/pages/crm/GoogleReviews.jsx');
    const body = jsx(page);
    assert.match(body, /const \[assignFailure, setAssignFailure\] = useState\(''\);/);
    assert.match(body, /const assignFailureRef = useRef\(null\);/);
    assert.match(body, /setAssignFailure\(getApiErrorMessage\(e, 'Could not update RSO\. The mapping was not changed\.'\)\)/,
        'the failure branch states the reason instead of raising a toast');
    assert.doesNotMatch(body, /toast\.error\(getApiErrorMessage\(e, 'Could not update RSO/,
        'the error toast is gone');
    /* Focused when it appears, cleared when the drawer opens or closes and when
       the reason is edited, and rendered inside the form. */
    assert.match(body, /useEffect\(\(\) => \{ if \(assignFailure\) assignFailureRef\.current\?\.focus\(\); \}, \[assignFailure\]\);/);
    assert.match(body, /<p className="gr-assign-failure" ref=\{assignFailureRef\} tabIndex=\{-1\} role="alert">/);
    assert.equal((body.match(/setAssignFailure\(''\)/g) || []).length, 4,
        'cleared on open, on close, on editing the reason and before each save');
    /* The drawer stays open: nothing in the failure branch closes it. */
    const save = body.slice(body.indexOf('const saveAssign = async'), body.indexOf('const requestSaveAssign'));
    const failureBranch = save.slice(save.indexOf('} else {'));
    assert.doesNotMatch(failureBranch, /closeAssign\(\)/, 'a failed save keeps the drawer and every value');
    /* And the block is styled like the WhatsApp Business precedent. */
    const css = read('src/styles/crm-pages.css');
    assert.match(rules(css, '.gr-assign-failure'), /color:\s*var\(--color-danger\)/);
    assert.match(rules(css, '.gr-assign-failure'), /background:\s*var\(--color-danger-soft\)/);
    assert.match(rules(css, '.gr-assign-failure:focus-visible'), /outline:[^;]*var\(--color-focus\)/);
});

test('CLEANUP-R1-G2-FU3: the order summary reports ordered, cancelled and to-supply pieces', () => {
    const page = read('src/pages/vendors/VendorOrderDetail.jsx');
    const body = jsx(page);
    assert.match(body, /const piecesText = \(bucket\) => \{/);
    assert.match(body, /return `\$\{ordered\} ordered · \$\{cancelled\} cancelled · \$\{supply\} to supply`;/,
        'the same wording the XLSX export and the PDF use');
    /* A missing figure is never printed as a cancelled 0. */
    assert.match(body, /if \(supply === null\) return 'Pieces not recorded';/);
    assert.match(body, /if \(ordered === null \|\| cancelled === null \|\| cancelled <= 0\) return `\$\{supply\} pcs`;/);
    /* Both places that used to print a bare piece count now go through it. */
    assert.match(body, /\{piecesText\(summary\.totals\)\}/, 'the card total');
    assert.match(body, /className="order-summary__pcs">\{piecesText\(cat\)\}</, 'and each category headline');
    assert.doesNotMatch(body, /\{summary\.totals\.pieces\} pcs/);
    assert.doesNotMatch(body, /\{cat\.pieces\} pcs/);
    /* The server really does send the two extra figures. */
    const summary = readDoc('backend/src/services/vendorOrderSummary.service.js');
    assert.match(summary, /orderedPieces: 0, cancelledPieces: 0/, 'every bucket carries them');
});

test('CLEANUP-R3-G2-FU4: both row-selection checkboxes are the shared AppCheckbox', () => {
    const table = read('src/components/shared/AppDataTable.jsx');
    const card = read('src/components/shared/MobileDataCard.jsx');
    for (const [name, src] of [['AppDataTable', table], ['MobileDataCard', card]]) {
        assert.match(src, /import \{ AppCheckbox \} from '\.\/AppCheckbox\.jsx';/, `${name} imports it`);
        assert.doesNotMatch(jsx(src), /type="checkbox"/, `${name} renders no bare checkbox input`);
    }
    const body = jsx(table);
    assert.match(body, /indeterminate=\{!allSelected && someSelected\}/,
        'the select-all box hands indeterminate to the component, which re-applies it after every render');
    assert.doesNotMatch(body, /node\.indeterminate/, 'the local ref callback is gone');
    assert.match(body, /onChange=\{\(checked\) => toggleAll\(checked\)\}/, "AppCheckbox's onChange is (checked, event)");
    assert.match(body, /onChange=\{\(checked\) => toggleRow\(row, index, checked\)\}/);
    assert.match(jsx(card), /<AppCheckbox\s+inline/, 'the phone card is already a <label>, so the inline variant avoids nesting one');
    /* The page stylesheet now sizes .app-checkbox__input and leaves the colour
       to the shared recipe. */
    const shared = read('src/components/shared/shared.css');
    const selection = rules(shared, '.mobile-data-card__select .app-checkbox__input,\n.app-data-table__selection .app-checkbox__input');
    assert.match(selection, /width:\s*var\(--icon-md\)/);
    assert.doesNotMatch(selection, /accent-color/, 'the gold action colour comes from .app-checkbox__input');
    assert.match(rules(shared, '.app-checkbox__input'), /accent-color:\s*var\(--color-accent-hover\)/);
});

test('DESIGN-R2-G4-FU6: Icons.jsx has the gift, and the occasion chip uses it instead of a calendar', () => {
    const icons = read('src/components/ui/Icons.jsx');
    assert.match(icons, /export const IconGift\s+= \(p\) => <Svg \{\.\.\.p\}>/);
    const c360 = read('src/pages/crm/Customer360.jsx');
    assert.match(c360, /import \{[^}]*\bIconGift\b[^}]*\} from '\.\.\/\.\.\/components\/ui\/Icons\.jsx';/);
    assert.match(jsx(c360), /const OccasionIcon = OCCASION_ICONS\[occasions\.next_occasion_type\] \|\| IconGift;/);
    assert.doesNotMatch(c360, /\bIconCalendar\b/, 'the calendar stand-in is gone, import and all');
    /* A birthday and an anniversary keep their own marks. */
    assert.match(jsx(c360), /const OCCASION_ICONS = \{ birthday: IconCake, anniversary: IconHeart \};/);
});

test('DESIGN-R2-G3-FU3: Customer 360 names the two ninth-batch calling events as the follow-ups page does', () => {
    const c360 = read('src/pages/crm/Customer360.jsx');
    const labels = jsx(c360).slice(jsx(c360).indexOf('const TIMELINE_TYPE_LABELS'), jsx(c360).indexOf('const SOURCE_LABELS'));
    assert.match(labels, /callback_task_created: 'Callback task created'/);
    assert.match(labels, /task_hand_over: 'Task handed over'/,
        "the generic fallback rendered this as 'Task hand over'");
    /* The same words the follow-ups workspace uses, so one customer's history
       does not read two ways. */
    const followUps = read('src/pages/crm/CustomerFollowUps.jsx');
    assert.match(followUps, /task_hand_over: 'Task handed over', callback_task_created: 'Callback task created'/);
    /* And the timeline really does carry them: they come straight from
       crm.customer_activity_events.event_type. */
    const service = readDoc('backend/src/services/crmCustomer.service.js');
    assert.match(service, /key: 'follow_up_activity',[^\n]*eventType: 'a\.event_type'/);
    assert.match(readDoc('backend/src/services/customerWorkflow.service.js'), /'task_hand_over'/);
});

test('DESIGN-R1-G5-FU10: no emerald left in training-pages.css, and the dead BranchesList.css link is unlinked', () => {
    const training = code(read('src/styles/training-pages.css'));
    assert.doesNotMatch(training, /var\(--emerald(-soft)?\)/, 'the legacy alias is gone');
    assert.doesNotMatch(training, /var\(--color-primary(-soft|-border|-hover)?\)/, 'and so is what it aliased');
    assert.doesNotMatch(training, /\.training-type-mark--document\s*\{/,
        'the Document override is deleted, so the mark takes the neutral base');
    /* The two marks that carry meaning keep their tones. */
    assert.match(rules(read('src/styles/training-pages.css'), '.training-type-mark--video'), /color:\s*var\(--info\)/);
    assert.match(rules(read('src/styles/training-pages.css'), '.training-type-mark--pdf'), /color:\s*var\(--danger\)/);
    /* theme.css is why --emerald was never a Pearl colour: it is the emerald. */
    const theme = code(read('src/styles/theme.css'));
    assert.match(theme, /--emerald:\s*var\(--color-primary\);/);
    assert.match(theme, /--color-primary:\s*var\(--color-emerald-600\);/);

    const doc = readDoc('docs/redesign-branches.md');
    assert.doesNotMatch(doc, /\[web\/src\/pages\/org\/BranchesList\.css\]/, 'no link to a file that is not there');
    assert.match(doc, /BranchesList\.css \| new file, since \*\*deleted\*\*/);
    assert.match(doc, /org-pages\.css\).*`\.org-branches-page`/, 'it says where the styles live now');
    assert.equal(fs.existsSync(new URL('../src/pages/org/BranchesList.css', import.meta.url)), false);
});

test('DESIGN-R4-G4-FU2 / OB-09: the phone picker scrim carries the scrim token, and the suppression is scoped', () => {
    const globals = code(read('src/styles/globals.css'));
    const scrim = [...globals.matchAll(/([^{}]*)\.ss\.is-open::before\s*\{([^}]*)\}/g)];
    assert.equal(scrim.length, 3,
        'the bottom-sheet rule, the later suppression, and the OB-09 scoped exemption');
    assert.match(scrim[0][2], /background:\s*color-mix\(in srgb, var\(--color-neutral-950\) 50%, transparent\)/,
        'the same recipe .drawer-scrim.is-open paints');
    assert.doesNotMatch(scrim[0][2], /rgba\(/, 'the pre-Pearl literal is gone');
    /* The blanket suppression still applies to an ordinary .ss dropdown: the
       owner asked for a scrim behind the PICKER, not behind every select. */
    assert.match(scrim[1][1].trim(), /^$/, 'the suppression is still the unscoped .ss.is-open rule');
    assert.match(scrim[1][2], /content:\s*none !important/, 'an ordinary phone dropdown still has no scrim');
    /* OWNER_DECISIONS batch 10 settled DESIGN-R4-G4-FU1: the /stock/norms
       product and branch pickers are exempt, so the shared.css scrim reaches
       every phone width instead of only the 721-767px band. */
    assert.match(scrim[2][1], /\.stock-matrix-page \.mobile-product-picker/, 'the exemption names the product picker');
    assert.match(scrim[2][1], /\.stock-matrix-page \.mobile-branch-switch/, 'the exemption names the branch switch');
    assert.match(scrim[2][2], /content:\s*""\s*!important/, 'and it puts the scrim back');
    assert.ok(globals.indexOf(scrim[1][0]) < globals.indexOf(scrim[2][0]),
        'the exemption comes after the suppression it overrides');
    const shared = code(read('src/components/shared/shared.css'));
    assert.match(shared, /color-mix\(in srgb, var\(--color-neutral-950\) 50%, transparent\)/,
        'and it matches the one scrim recipe, which is the point of the change');
});

test('CLEANUP-R2-G7-FU6: RULEBOOK sections 3 and 4 describe the Pearl controls; only the history still says indigo', () => {
    const rulebook = readDoc('docs/design-system/RULEBOOK.md');
    const sections34 = rulebook.slice(rulebook.indexOf('## 3.'), rulebook.indexOf('## 5.'));
    assert.ok(sections34.length > 500, 'sections 3 and 4 are found');
    assert.doesNotMatch(sections34, /indigo/i, 'no indigo left in the component or data rules');
    assert.match(sections34, /gold `--color-accent-soft` highlight/, 'the select highlight is described as it is');
    assert.match(sections34, /selected = `--gold-soft` fill on a `--gold` border, no gradient/);
    assert.match(sections34, /`\.sov-code\.sov-code--emp`/, 'the emp-code chip names the class it renders');
    /* The historical paragraph in section 1 keeps the record on purpose. */
    assert.match(rulebook.slice(0, rulebook.indexOf('## 3.')), /Anvatrix indigo language that used to be here/);
    /* And the code backs the three claims. */
    const shell = code(read('src/styles/shell.css'));
    assert.match(shell, /\.ss-opt\.is-hl,\s*\.ss-opt:hover \{\s*background: var\(--color-accent-soft\)/);
    const shared = read('src/components/shared/shared.css');
    assert.match(rules(shared, '.entity-filter-chip.is-active'), /background:\s*var\(--gold-soft\)/);
    assert.match(read('src/pages/crm/components/CrmShared.jsx'), /className="sov-code sov-code--emp"/);
});

test('CLEANUP-R2-G6-FU7: target-editors.browser.mjs resolves playwright the way the other fixtures do', () => {
    const fixture = read('test/target-editors.browser.mjs');
    assert.match(fixture, /const moduleRoot = process\.env\.SUNAAR_QA_NODE_MODULES;/);
    assert.match(fixture, /require\(moduleRoot \? path\.join\(moduleRoot, 'playwright'\) : 'playwright'\)/);
    assert.doesNotMatch(fixture, /path\.join\(process\.env\.SUNAAR_QA_NODE_MODULES, 'playwright'\)/,
        'path.join(undefined, …) no longer throws before the first assertion');
});
