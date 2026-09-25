/* U236 / U043: the design docs quote theme.css exactly and no longer carry
   the superseded loading rule or the indigo palette as current guidance.
   Reads files only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const read = async (relative) => (await fs.readFile(new URL(`../../${relative}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
/* theme.css (the approved Pearl & Platinum token file) was deleted by the
   Anvatrix rewrite; its successor is the Anvatrix token file, so the rules
   below are checked against what actually ships. */
const theme = await read('web/src/anvatrix/design/tokens.css');
const designSystem = await read('docs/design-system/DESIGN_SYSTEM.md');
const rulebook = await read('docs/design-system/RULEBOOK.md');
const masters = await read('docs/design-system/MASTER_COMPONENTS.md');
const accessibility = await read('docs/design-system/ACCESSIBILITY.md');
const componentRules = await read('docs/design-system/COMPONENT_RULES.md');
const checklist = await read('UI_CHECKLIST.md');

/* The token file defines the light values first and redefines them for dark;
   the first definition is light, the second dark. */
const values = (name) => [...theme.matchAll(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, 'gi'))].map((match) => match[1].toLowerCase());
const CATEGORY = ['gold', 'diamond', 'pjws', 'others'];
const AGE = ['normal', 'monitor', 'push', 'clearance', 'dead'];
const section = (doc, heading) => {
    const start = doc.indexOf(heading);
    assert.ok(start >= 0, `Missing section ${heading}`);
    const next = doc.indexOf('\n### ', start + heading.length);
    return doc.slice(start, next < 0 ? undefined : next);
};

/* The owner's token file sets each theme on its own .ax-root block. */
const themeBlock = (mode) => {
    const opener = mode === 'light' ? '.ax-root, .ax-root[data-theme="light"] {' : `.ax-root[data-theme="${mode}"] {`;
    const at = theme.indexOf(opener);
    assert.ok(at >= 0, `the token file defines the ${mode} theme`);
    return theme.slice(at, theme.indexOf('\n}', at));
};
const inTheme = (mode, name) => themeBlock(mode).match(new RegExp(`${name}:\\s*(#[0-9a-f]{6,8});`, 'i'))?.[1]?.toLowerCase();
const vendorTurn = await read('web/src/anvatrix/vendor-turn-bridge.css');
const vendorTurnPage = await read('web/src/pages/sales/VendorTurnDashboard.jsx');

test('the category series reads theme tokens that exist in both themes', () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "DESIGN_SYSTEM quotes the Pearl --color-category-* values, which the
       token file ships in light and dark" (OQ-18) — the owner's own design
       has no --color-category-* tokens; it colours the four categories with
       its chart hues (gold --chart-4, diamond --chart-3, PJWS --chart-2,
       Others --chart-5) in vendor-turn-bridge.css. What is not about the look
       still holds: every category colour is a token, and that token is
       defined for light and dark. (DESIGN_SYSTEM.md still quotes the Pearl
       series; the docs are stale, not the design.) */
    const CATEGORY_TOKENS = { 'gold-plain': '--chart-4', 'diamond-jewellery': '--chart-3', pjws: '--chart-2', others: '--chart-5' };
    for (const [slug, token] of Object.entries(CATEGORY_TOKENS)) {
        const rule = vendorTurn.match(new RegExp(`\\.vtx-catdot--${slug}\\s*\\{\\s*background:\\s*var\\((--[\\w-]+)\\);`));
        assert.ok(rule, `${slug} has a category dot rule`);
        assert.equal(rule[1], token, `${slug} reads ${token}`);
        assert.ok(inTheme('light', token) && inTheme('dark', token), `${token} is defined for light and dark`);
    }
    assert.doesNotMatch(vendorTurn.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b/i, 'no hex literal in the category and age styles');
});

test('the stock-age ramp reads theme tokens that exist in both themes and stays a labelled state ramp', () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "DESIGN_SYSTEM documents the Pearl --color-age-* ramp, which the token
       file ships in light and dark" (OQ-18) — the owner's own design maps the
       ramp onto its state tokens (normal --success, monitor --warning, push
       --accent, clearance --danger, dead --ink-muted) in
       vendor-turn-bridge.css. Still binding: tokens only, both themes, and
       the ramp is always shown with its label (VendorTurnDashboard). */
    const AGE_TOKENS = { normal: '--success', monitor: '--warning', push: '--accent', clearance: '--danger', dead: '--ink-muted' };
    for (const key of AGE) {
        const token = AGE_TOKENS[key];
        assert.match(vendorTurn, new RegExp(`--vtx-age-${key}:\\s*var\\(${token}\\);`), `${key} reads ${token}`);
        assert.match(vendorTurn, new RegExp(`\\.vtx-age--${key}\\s*\\{\\s*background:\\s*var\\(--vtx-age-${key}\\);`), `${key} has its ramp class`);
        assert.ok(inTheme('light', token) && inTheme('dark', token), `${token} is defined for light and dark`);
    }
    assert.match(vendorTurnPage, /const AGE_TONE = \['normal', 'monitor', 'push', 'clearance', 'dead'\];/);
});

test('the loading contract: BrandLoader only for boot and shell-less pages, skeletons in page', () => {
    for (const [name, doc] of [['RULEBOOK', rulebook], ['MASTER_COMPONENTS', masters]]) {
        assert.doesNotMatch(doc, /Max EK BrandLoader visible per page/, name);
        assert.doesNotMatch(doc, /THE loading state everywhere/, name);
        assert.doesNotMatch(doc, /page-level, max EK per page/, name);
        for (const term of ['RouteContentSkeleton', 'EntitySkeletonList', 'AppDataTable', 'SectionCard', '.kpi.is-loading', 'ProtectedRoute']) {
            assert.ok(doc.includes(term), `${name} names ${term}`);
        }
    }
});

test('superseded palette guidance is marked and no longer prescribed', () => {
    const banner = 'Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md, OQ-18).';
    for (const [name, doc] of [['RULEBOOK', rulebook], ['MASTER_COMPONENTS', masters], ['ACCESSIBILITY', accessibility], ['UI_CHECKLIST', checklist]]) {
        assert.ok(doc.includes(banner), `${name} carries the banner`);
    }
    assert.ok(componentRules.includes('Superseded by Pearl & Platinum'), 'COMPONENT_RULES marks the old focus ring');
    assert.doesNotMatch(masters, /\(LOCKED\)|LOCKED, in `kpi\.css`/, 'Old category and KpiCard palettes are not locked');
    assert.doesNotMatch(accessibility, /outline: 2px solid var\(--gold\)/);
    assert.match(accessibility, /var\(--color-focus\)/);
    assert.doesNotMatch(componentRules, /focus ring using `--gold-glow`\./);
    assert.doesNotMatch(checklist, /live indigo tokens only/);
    assert.doesNotMatch(checklist, /\(indigo accent, not gold\)/);
    assert.doesNotMatch(checklist, /the live direction is indigo\/violet Anvatrix\. \*\*Always/);
    assert.ok(checklist.includes('Canvas `#f7f7f5`'));
});

test('the palette the token file ships is the owner’s, in light and dark', () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the token file and RULEBOOK both carry the Pearl values (canvas
       #f7f7f5, gold action #94681e, ice-blue #48688f / #eef3f8, the category
       and age series)" — the owner's own design is teal / orange / violet
       (--brand, --accent, --violet) with no gold or ice-blue. Asserted here:
       that palette is what ships, in both themes. (RULEBOOK.md still quotes
       Pearl; the docs are stale, not the design.) */
    assert.equal(inTheme('light', '--brand'), '#007495');
    assert.equal(inTheme('light', '--accent'), '#bd410a');
    assert.equal(inTheme('light', '--violet'), '#9300e4');
    for (const token of ['--brand', '--brand-ink', '--accent', '--violet', '--success', '--warning', '--danger', '--ink', '--surface', '--surface-page', '--border']) {
        assert.ok(inTheme('light', token), `${token} light`);
        assert.ok(inTheme('dark', token), `${token} dark`);
        assert.notEqual(inTheme('light', token), inTheme('dark', token), `${token} differs between light and dark`);
    }
    for (const hex of ['#94681e', '#48688f', '#eef3f8']) {
        assert.ok(!theme.toLowerCase().includes(hex), `the token file carries no Pearl gold / ice-blue ${hex}`);
    }
});
