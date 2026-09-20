/* U236 / U043: the design docs quote theme.css exactly and no longer carry
   the superseded loading rule or the indigo palette as current guidance.
   Reads files only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const read = (relative) => fs.readFile(new URL(`../../${relative}`, import.meta.url), 'utf8');
const theme = await read('web/src/styles/theme.css');
const designSystem = await read('docs/design-system/DESIGN_SYSTEM.md');
const rulebook = await read('docs/design-system/RULEBOOK.md');
const masters = await read('docs/design-system/MASTER_COMPONENTS.md');
const accessibility = await read('docs/design-system/ACCESSIBILITY.md');
const componentRules = await read('docs/design-system/COMPONENT_RULES.md');
const checklist = await read('UI_CHECKLIST.md');

/* theme.css defines the light values in :root and redefines them for dark;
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

test('DESIGN_SYSTEM lists the category series in both themes exactly as theme.css', () => {
    const block = section(designSystem, '### Category series');
    for (const key of CATEGORY) {
        const [light, dark] = values(`--color-category-${key}`);
        assert.ok(light && dark, `theme.css defines light and dark ${key}`);
        assert.match(block, new RegExp(`--color-category-${key}:\\s*${light}`, 'i'), `light ${key}`);
        assert.match(block, new RegExp(`--color-category-${key}:\\s*${dark}`, 'i'), `dark ${key}`);
    }
});

test('DESIGN_SYSTEM documents the stock-age ramp in both themes exactly as theme.css, as a labelled state ramp', () => {
    const block = section(designSystem, '### Stock-age ramp');
    for (const key of AGE) {
        const [light, dark] = values(`--color-age-${key}`);
        assert.ok(light && dark, `theme.css defines light and dark ${key}`);
        const lightAt = block.search(new RegExp(`--color-age-${key}:\\s*${light}`, 'i'));
        const darkAt = block.search(new RegExp(`--color-age-${key}:\\s*${dark}`, 'i'));
        assert.ok(lightAt >= 0 && darkAt > lightAt, `${key}: light then dark`);
    }
    assert.match(block, /state/i);
    assert.match(block, /label/i);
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
    /* The Pearl values the RULEBOOK now prescribes come from theme.css. */
    for (const key of CATEGORY) assert.ok(rulebook.includes(values(`--color-category-${key}`)[0]), `RULEBOOK category ${key}`);
    for (const key of AGE) assert.ok(rulebook.includes(values(`--color-age-${key}`)[0]), `RULEBOOK age ${key}`);
    for (const hex of ['#f7f7f5', '#e3e5e8', '#1c2024', '#656c75', '#94681e', '#48688f', '#eef3f8']) {
        assert.ok(theme.toLowerCase().includes(hex), `theme.css defines ${hex}`);
        assert.ok(rulebook.includes(hex), `RULEBOOK quotes ${hex}`);
    }
});
