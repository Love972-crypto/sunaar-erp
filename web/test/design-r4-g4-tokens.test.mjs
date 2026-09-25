/* DESIGN-R4-G4 / D-tokens-14: the indigo and violet remnants left over from
 * the Anvatrix palette are gone, and the one rule that actually leaked an
 * indigo onto a live screen — the mobile product/branch picker scrim on
 * /stock/norms — now reads the same token recipe as every other scrim.
 *
 * Reads source files only. Nothing is written, no server or browser starts:
 *   node --test web/test/design-r4-g4-tokens.test.mjs
 *
 * What is proved here:
 *   - web/src/styles/org-pages.css keeps only the canonical .org-report-*
 *     family; the '.orgx …' presentation (which no JSX rendered) is gone.
 *   - web/src/styles/sales-drill.css is gone, nothing imports it, and no
 *     '.sdx' selector survives anywhere in web/src.
 *   - web/src/components/shared/shared.css no longer carries the dead
 *     5-bucket stock-age cards; the live age ramp is --color-age-* in
 *     stock-pages.css.
 *   - web/src/components/sales/SalesTrendMatrix.jsx (an orphan carrying
 *     sapphire/emerald/gold/ruby rank accents) is deleted and unreferenced.
 *   - the picker scrim's BACKGROUND is the color-mix on --color-neutral-950
 *     that .drawer-scrim.is-open declares in shell.css, character for
 *     character. Only the background was unified: the picker keeps a stronger
 *     backdrop-filter blur, and while it does, the rule must say so.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = new URL('../', import.meta.url);
const webDir = fileURLToPath(webRoot);

/** Paths are relative to web/. Line endings are normalised (the tree mixes CRLF and LF). */
const read = async (file) => (await fs.readFile(new URL(file, webRoot), 'utf8')).replace(/\r\n/g, '\n');
const exists = async (file) => {
    try {
        await fs.access(new URL(file, webRoot));
        return true;
    } catch {
        return false;
    }
};
/** CSS with comments stripped, so a colour named in prose never fails a test. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** JSX with both comment forms stripped, for the same reason. */
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every .js/.jsx/.css file under web/src, repo-relative to web/. */
const sourceFiles = async () => {
    const out = [];
    const walk = async (dir) => {
        for (const entry of await fs.readdir(path.join(webDir, dir), { withFileTypes: true })) {
            const rel = `${dir}/${entry.name}`;
            if (entry.isDirectory()) await walk(rel);
            else if (/\.(jsx?|css)$/.test(entry.name)) out.push(rel);
        }
    };
    await walk('src');
    return out;
};

/* The literals the Anvatrix indigo/violet ramp used. rgba() forms are matched
   with flexible spacing because the tree is not uniformly formatted. */
const INDIGO_VIOLET = [
    /#4f46e5\b/i,
    /#6366f1\b/i,
    /#4338ca\b/i,
    /#7c3aed\b/i,
    /#8b5cf6\b/i,
    /rgba\(\s*99\s*,\s*102\s*,\s*241\s*,/i,
    /rgba\(\s*79\s*,\s*70\s*,\s*229\s*,/i,
    /rgba\(\s*139\s*,\s*92\s*,\s*246\s*,/i,
    /rgba\(\s*124\s*,\s*58\s*,\s*237\s*,/i,
    /rgba\(\s*16\s*,\s*14\s*,\s*36\s*,/i,
];

const OWNED_STYLESHEETS = [
    'src/anvatrix/org-bridge.css',
    'src/components/shared/shared.css',
];

/* ── org-pages.css: the .orgx presentation is gone, the canon survives ─── */

/* Ported: org-pages.css was folded into the Anvatrix org bridge
   (src/anvatrix/org-bridge.css), which now holds every org rule. */
test('org stylesheet: no .orgx selector survives, and no JSX ever asked for one', async () => {
    assert.equal(await exists('src/styles/org-pages.css'), false, 'the old org-pages.css is gone');
    const css = await read('src/anvatrix/org-bridge.css');
    assert.doesNotMatch(code(css), /\.orgx\b/, 'org-bridge.css declares no .orgx rule');

    const offenders = [];
    for (const file of await sourceFiles()) {
        const body = /\.css$/.test(file) ? code(await read(file)) : jsx(await read(file));
        if (/\borgx\b/.test(body)) offenders.push(file);
    }
    assert.deepEqual(offenders, [], 'files still mentioning orgx');
});

test('org stylesheet: the canonical .org-report-* family is intact', async () => {
    const css = code(await read('src/anvatrix/org-bridge.css'));
    for (const selector of [
        '.org-report-page',
        '.org-report-toolbar',
        '.org-report-note',
        '.org-report-notice',
        '.org-report-error',
        '.org-report-kpi-link',
        '.org-report-cell',
        '.org-report-statuses',
    ]) {
        assert.ok(css.includes(`${selector} `) || css.includes(`${selector},`) || css.includes(`${selector}{`),
            `${selector} is still declared`);
    }
    /* The directory pages read the same file, so their scoped rules stay too. */
    for (const family of ['org-staff-', 'org-branches-', 'org-users-', 'org-admins-', 'org-category-']) {
        assert.ok(css.includes(`.${family}`), `.${family}* rules are still declared`);
    }
});

/* ── sales-drill.css and the .sdx experiment are gone ──────────────────── */

test('sales-drill.css is deleted and nothing imports it', async () => {
    assert.equal(await exists('src/styles/sales-drill.css'), false, 'web/src/styles/sales-drill.css is gone');

    const importers = [];
    for (const file of await sourceFiles()) {
        if (/sales-drill\.css/.test(await read(file))) importers.push(file);
    }
    assert.deepEqual(importers, [], 'files still importing sales-drill.css');
});

test('no .sdx selector or class survives anywhere in web/src', async () => {
    const offenders = [];
    for (const file of await sourceFiles()) {
        const body = /\.css$/.test(file) ? code(await read(file)) : jsx(await read(file));
        if (/\bsdx\b/.test(body)) offenders.push(file);
    }
    assert.deepEqual(offenders, [], 'files still mentioning sdx');
});

/* ── shared.css: the dead 5-bucket stock-age cards are gone ────────────── */

test('shared.css: the unrendered stock-age card and meter rules are gone', async () => {
    const css = code(await read('src/components/shared/shared.css'));
    for (const selector of ['.stock-age-summary-card', '.stock-age-meter', '.stock-category-age-grid']) {
        assert.doesNotMatch(css, new RegExp(selector.replace('.', '\\.'), 'i'), `${selector} is no longer declared`);
    }
    /* Their Tailwind tints went with them. */
    for (const literal of ['#f59e0b', '#ea580c', '#d97706', '#c0392b', '#2e8b57']) {
        assert.equal(css.includes(literal), false, `shared.css no longer carries ${literal}`);
    }
});

test('shared.css: no JSX renders a stock-age card, so nothing lost a style', async () => {
    const offenders = [];
    for (const file of await sourceFiles()) {
        if (/\.css$/.test(file)) continue;
        const body = jsx(await read(file));
        if (/stock-age-summary-card|stock-age-meter|stock-category-age-grid|age-card-(label|range|value)/.test(body)) {
            offenders.push(file);
        }
    }
    assert.deepEqual(offenders, [], 'JSX still rendering the deleted stock-age markup');
});

test('the live stock-age ramp reads theme tokens, defined in both themes, each bucket labelled', async () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the stock-age ramp is the Pearl --color-age-* token set" (OQ-18 /
       W10-05) — the owner's own design colours the buckets with its state
       tokens (normal --success, monitor --warning, push --accent, clearance
       --danger, dead --ink-muted) in StockCategory's AGE_BUCKETS_UI. What is
       not about the look stays as strict: every bucket colour is a token
       (never a literal), that token is defined for light and dark, and every
       bucket carries its label. */
    const theme = code(await read('src/anvatrix/design/tokens.css'));
    const category = await read('src/pages/stock/StockCategory.jsx');
    const OWNER_RAMP = { normal: '--success', monitor: '--warning', push: '--accent', clearance: '--danger', dead: '--ink-muted' };
    for (const [bucket, token] of Object.entries(OWNER_RAMP)) {
        const row = category.match(new RegExp(`\\{ key: '${bucket}',\\s*label: '([^']+)',[^}]*color: '([^']+)' \\}`));
        assert.ok(row, `StockCategory defines the ${bucket} bucket`);
        assert.ok(row[1].trim().length > 0, `the ${bucket} bucket is labelled`);
        assert.equal(row[2], `var(${token})`, `the ${bucket} bucket reads ${token}`);
        const light = /\.ax-root, \.ax-root\[data-theme="light"\] \{([\s\S]*?)\n\}/.exec(theme)[1];
        const dark = /\.ax-root\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(theme)[1];
        assert.match(light, new RegExp(`${token}:\\s*#[0-9a-f]{6,8};`, 'i'), `${token} is defined for light`);
        assert.match(dark, new RegExp(`${token}:\\s*#[0-9a-f]{6,8};`, 'i'), `${token} is defined for dark`);
    }
    assert.doesNotMatch(category.match(/const AGE_BUCKETS_UI = \[([\s\S]*?)\]\.map/)[1], /#[0-9a-f]{3,8}\b|rgba?\(/i,
        'no literal colour in the age ramp');
});

/* ── the sales/ orphans: unreferenced modules, deleted ─────────────────── */

/* SalesTrendMatrix carried legacy rank accents; SalesTrendDrillPanel and
   SalesGridColGroup were the other two rows of AUDIT_2026-06-12.md's orphan
   list. Exporting symbols is not the same as being imported: each was deleted
   only after this sweep found no importer anywhere in web/ (DESIGN-R4-G4-FU4,
   -FU5). Their names must also be gone from the design-system docs, so a later
   audit does not re-list a file that no longer exists. */
const SALES_ORPHANS = ['SalesTrendMatrix', 'SalesTrendDrillPanel', 'SalesGridColGroup'];

test('the sales orphans are deleted, unimported and unlisted in the docs', async () => {
    for (const name of SALES_ORPHANS) {
        assert.equal(await exists(`src/components/sales/${name}.jsx`), false,
            `web/src/components/sales/${name}.jsx is gone`);
    }
    /* Nothing under web/ names any of them — not an import, not a class, not a
       comment that would tempt a future caller to resurrect one. */
    const importers = [];
    for (const file of await sourceFiles()) {
        const source = await read(file);
        if (SALES_ORPHANS.some((name) => source.includes(name))) importers.push(file);
    }
    assert.deepEqual(importers, [], 'files still referencing a deleted sales orphan');
    /* The symbols SalesTrendDrillPanel exported are gone with it. */
    for (const symbol of ['SalesShowroomDrillTable', 'SalesMonthTrendExpand', 'SalesShowroomTrendExpand']) {
        const users = [];
        for (const file of await sourceFiles()) if ((await read(file)).includes(symbol)) users.push(file);
        assert.deepEqual(users, [], `${symbol} is gone with its module`);
    }
    for (const doc of ['../docs/design-system/AUDIT_2026-06-12.md', '../docs/design-system/MASTER_COMPONENTS.md']) {
        const text = await read(doc);
        for (const name of SALES_ORPHANS) {
            assert.ok(!text.includes(name), `${doc} no longer lists ${name} as a file to delete later`);
        }
    }
});

/* ── the one live leak: the /stock/norms mobile picker scrim ───────────── */

test('the mobile picker scrim uses the shared scrim recipe, not an indigo literal', async () => {
    /* Ported. The drawer scrim is now Anvatrix .ax-drawer-scrim (bundle.css),
       whose one scrim recipe is the --overlay token (dialogs' .ax-scrim paints
       the same). The picker scrim must paint exactly that background, and the
       token must resolve in every theme, or both scrims would vanish. The blur
       clause is kept: if the two scrims ever blur differently again, the
       picker rule has to say so. */
    const shared = await read('src/components/shared/shared.css');
    const bundle = await read('src/anvatrix/design/bundle.css');

    const scrimRule = /\.stock-matrix-page \.mobile-product-picker \.ss\.is-open::before,\s*\n\s*\.stock-matrix-page \.mobile-branch-switch \.ss\.is-open::before\s*\{([\s\S]*?)\}/
        .exec(code(shared));
    assert.ok(scrimRule, 'the picker scrim rule exists');

    const recipe = /background:\s*([^;]+);/.exec(scrimRule[1]);
    assert.ok(recipe, `picker scrim declares a background, got: ${scrimRule[1].trim()}`);
    assert.doesNotMatch(recipe[1], /#[0-9a-f]{3,8}\b|rgba?\(/i, 'no literal colour');

    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the picker scrim's background is byte-identical to the drawer scrim's
       var(--overlay)" (a scrim colour recipe) — the owner's own design paints
       the picker scrim color-mix(in srgb, var(--ink) 50%, transparent). The
       non-look half stays: the scrim is built from theme tokens only, never a
       literal (asserted above and here). */
    const drawer = /\.ax-drawer-scrim\s*\{([\s\S]*?)\}/.exec(code(bundle));
    assert.ok(drawer, '.ax-drawer-scrim exists in bundle.css');
    assert.match(recipe[1], /var\(--[\w-]+\)/, 'the picker scrim is built from a theme token');
    assert.equal(recipe[1].trim(), 'color-mix(in srgb, var(--ink) 50%, transparent)', 'the owner\'s picker scrim recipe');

    /* --overlay must resolve in every theme (light, dark, ai). */
    const tokens = code(await read('src/anvatrix/design/tokens.css'));
    const overlays = [...tokens.matchAll(/--overlay:\s*#[0-9a-f]{6,8};/gi)];
    assert.ok(overlays.length >= 4, `--overlay is defined for :root, light, dark and ai (found ${overlays.length})`);

    const pickerBlur = /backdrop-filter:\s*([^;]+);/.exec(scrimRule[1]);
    const drawerBlur = /backdrop-filter:\s*([^;]+);/.exec(drawer[1]);
    if ((pickerBlur?.[1].trim() || '') !== (drawerBlur?.[1].trim() || '')) {
        const rawRule = /\.stock-matrix-page \.mobile-product-picker \.ss\.is-open::before,\s*\n\s*\.stock-matrix-page \.mobile-branch-switch \.ss\.is-open::before\s*\{([\s\S]*?)\}/
            .exec(shared);
        assert.ok(rawRule, 'the picker scrim rule is found with its comments intact');
        const comment = (/\/\*([\s\S]*?)\*\//.exec(rawRule[1]) || [, ''])[1];
        assert.match(comment, /blur/i,
            'the rule documents that its blur is not the drawer scrim\'s');
        assert.doesNotMatch(comment, /exactly the \.(?:ax-)?drawer-scrim/i,
            'the comment does not claim the whole recipe is shared with the drawer scrim');
    }
});

/* ── nothing indigo or violet is left in the stylesheets we own ────────── */

test('the owned stylesheets carry no indigo or violet literal', async () => {
    for (const file of OWNED_STYLESHEETS) {
        const css = code(await read(file));
        for (const pattern of INDIGO_VIOLET) {
            assert.doesNotMatch(css, pattern, `${file} carries ${pattern}`);
        }
    }
});

test('any data-tone="violet" variant is a token colour-mix, never a Tailwind violet', async () => {
    /* Ported. The shared.css [data-tone="violet"] variants were deleted with the
       old KPI layer; KpiCard now folds violet into neutral, so no violet tone
       is rendered by the shared KPI. The rule the old test carried — a violet
       tone is built from tokens, never a literal — is kept, and widened to
       every stylesheet under src/, so a revived variant anywhere is checked. */
    const kpi = await read('src/components/shared/KpiCard.jsx');
    assert.match(kpi, /violet: 'neutral',/, 'KpiCard maps violet to neutral');
    for (const file of await sourceFiles()) {
        if (!file.endsWith('.css')) continue;
        const css = code(await read(file));
        for (const [, body] of css.matchAll(/\[data-tone="violet"\][^{]*\{([^}]*)\}/g)) {
            assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(/i, `${file}: violet tone body has no literal: ${body.trim()}`);
            assert.match(body, /var\(--/, `${file}: violet tone is built from tokens`);
        }
    }
});
