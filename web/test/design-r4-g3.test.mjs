/* Design cleanup DESIGN-R4-G3 — approved-canvas deviations in the shared
 * SectionCard, the app shell's nested nav head and the Calling workspace
 * (Customer Follow-ups). Source files and server-rendered markup only: nothing
 * is written to disk, no server, database or browser is started.
 *
 * Items proved here:
 *   D-tokens-16                   controls a finger drives are 44 x 44 wherever
 *                                 a finger drives them: the SectionCard collapse
 *                                 toggle and the compact pager buttons at every
 *                                 phone AND tablet width and on any coarse
 *                                 pointer (tablets used to get a 24px pager
 *                                 button and a toggle narrower than 44px), and
 *                                 a nested nav head is the canvas's 36px child
 *                                 nav row instead of 33px.
 *   D-Calling-workspace-deskto-9  provenance subs are ice-blue, not muted grey:
 *                                 SectionCard gains subTone="provenance"
 *                                 (--color-provenance, owner decision OQ-18),
 *                                 and the Customer context scope line, the My
 *                                 queue scope line and the Today's work
 *                                 business date pass it. A sub that describes
 *                                 ordering ("Newest first · earlier remarks
 *                                 stay") stays muted.
 *
 *   node --test web/test/design-r4-g3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const read = (file) => fs.readFileSync(path.join(web, file), 'utf8').replace(/\r\n/g, '\n');
/** CSS with comments stripped, so a token named in prose never passes a test. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** JSX with both comment forms stripped, for the same reason. */
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Declarations of every rule whose selector list is exactly `selector`. */
const allRules = (css, selector) => [...code(css).matchAll(new RegExp(`(?:^|[};\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
const rules = (css, selector) => {
    const found = allRules(css, selector);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};
/** The body of the first @media block whose condition matches `query`. */
const media = (css, query) => {
    const body = code(css);
    const at = body.indexOf(`@media ${query}`);
    assert.ok(at >= 0, `@media ${query} exists`);
    let depth = 0;
    for (let i = body.indexOf('{', at); i < body.length; i += 1) {
        if (body[i] === '{') depth += 1;
        else if (body[i] === '}') {
            depth -= 1;
            if (depth === 0) return body.slice(body.indexOf('{', at) + 1, i);
        }
    }
    throw new Error(`@media ${query} is not closed`);
};

const sectionCss = read('src/components/shared/section-card.css');
const shellCss = read('src/styles/shell.css');
const themeCss = read('src/styles/theme.css');
const responsiveCss = read('src/styles/responsive-system.css');
const kpiCss = read('src/components/shared/kpi.css');
const followUps = read('src/pages/crm/CustomerFollowUps.jsx');

/* ─── The rendered component, for the parts only markup can prove ────────
   One bundle: the real SectionCard, and the real Customer Follow-ups page
   inside a router, a query client and the auth provider, rendered to static
   markup. React Query never fetches on the server, so the page renders its
   first-load frame — enough for a card header, which stays visible in every
   section state. */
const { buildSync } = createRequire(import.meta.url)('esbuild');
const entry = `
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './src/context/AuthContext.jsx';
import { SectionCard } from './src/components/shared/SectionCard.jsx';
import { KpiCard } from './src/components/shared/KpiCard.jsx';
import CustomerFollowUps from './src/pages/crm/CustomerFollowUps.jsx';

export const card = (props) => renderToStaticMarkup(
    h(SectionCard, { id: 'qa-section', title: 'Customer context', ...props }, h('p', null, 'Section body')));

export const kpi = (props) => renderToStaticMarkup(
    h(KpiCard, { label: 'Kitty callbacks', value: 4, ...props }));

export const page = (state = null) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    return renderToStaticMarkup(h(QueryClientProvider, { client },
        h(AuthProvider, null,
            h(MemoryRouter, { initialEntries: [{ pathname: '/crm/follow-ups', state }] },
                h(Routes, null, h(Route, { path: '/crm/follow-ups', element: h(CustomerFollowUps) }))))));
};
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: web, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.js': 'jsx', '.svg': 'empty', '.png': 'empty', '.jpg': 'empty', '.woff2': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.join(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
assert.equal(bundle.errors.length, 0, 'SectionCard, KpiCard and the Customer Follow-ups page compile');
const { card, kpi, page } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
/* The sub span of a card whose title is `title`, as rendered. */
const subOf = (html, title) => {
    const at = html.indexOf(`>${title}</span>`);
    assert.ok(at >= 0, `a card titled ${title} is rendered`);
    const start = html.indexOf('<span', at);
    assert.ok(start >= 0 && start < html.indexOf('</button>', at), `the ${title} card has a sub`);
    return html.slice(start, html.indexOf('</span>', start) + 7);
};

/* ─── D-Calling-workspace-deskto-9: provenance subs ──────────────────────── */

test('SectionCard: subTone="provenance" marks the sub, and nothing else changes', () => {
    const plain = card({ sub: 'Newest first · earlier remarks stay' });
    assert.match(plain, /class="sov-card__sub"/, 'a sub with no tone keeps the muted class alone');
    assert.doesNotMatch(plain, /sov-card__sub--/, 'and takes no tone modifier');

    const ice = card({ sub: 'Within your access · India time', subTone: 'provenance' });
    assert.match(ice, /class="sov-card__sub sov-card__sub--provenance"/, 'a provenance sub carries both classes');
    /* The toggle is still described by the sub: the tone never breaks the
       accessible description (DESIGN-R1-G4's heading contract). */
    const described = /aria-describedby="([^"]+)"/.exec(ice);
    assert.ok(described, 'the toggle still names its description');
    assert.match(ice, new RegExp(`class="sov-card__sub sov-card__sub--provenance" id="${described[1]}"`), 'which is that sub');
});

test('SectionCard: an unknown tone is ignored rather than painted', () => {
    for (const tone of ['muted', 'danger', 'provenance ', 'PROVENANCE', '']) {
        const html = card({ sub: 'Within your access', subTone: tone });
        assert.match(html, /class="sov-card__sub"/, `subTone=${JSON.stringify(tone)} keeps the default`);
        assert.doesNotMatch(html, /sov-card__sub--/, `subTone=${JSON.stringify(tone)} adds no modifier class`);
    }
});

/* ─── DESIGN-R4-G3-FU1: the same rule on the KPI sub ─────────────────────── */

test('KpiCard: subTone="provenance" marks the sub, and an unknown tone is ignored', () => {
    const plain = kpi({ sub: 'Due on the day only' });
    assert.match(plain, /class="kpi__sub"/, 'a sub with no tone keeps the muted class alone');
    assert.doesNotMatch(plain, /kpi__sub--/, 'and takes no tone modifier');

    const ice = kpi({ sub: "This month's register", subTone: 'provenance' });
    assert.match(ice, /class="kpi__sub kpi__sub--provenance"/, 'a provenance sub carries both classes');

    for (const tone of ['muted', 'danger', 'provenance ', 'PROVENANCE', '']) {
        const html = kpi({ sub: "This month's register", subTone: tone });
        assert.match(html, /class="kpi__sub"/, `subTone=${JSON.stringify(tone)} keeps the default`);
        assert.doesNotMatch(html, /kpi__sub--/, `subTone=${JSON.stringify(tone)} adds no modifier class`);
    }
    /* The tone is not a second value state: it never reaches the headline. */
    assert.doesNotMatch(kpi({ sub: 'x', subTone: 'provenance' }), /kpi__value[^"]*provenance/);
});

test('the KPI provenance sub is the same ice token, and only the colour changes', () => {
    assert.match(rules(kpiCss, '.kpi__sub--provenance'), /color:\s*var\(--color-provenance\)/);
    assert.doesNotMatch(rules(kpiCss, '.kpi__sub--provenance'), /font-size|letter-spacing|text-transform/);
    assert.match(rules(kpiCss, '.kpi__sub'), /color:\s*var\(--color-text-muted\)/, 'the default KPI sub stays muted grey');
});

test('the provenance sub is the ice token, in both themes', () => {
    assert.match(rules(sectionCss, '.sov-card__sub--provenance'), /color:\s*var\(--color-provenance\)/);
    /* Only the colour changes: size, tracking and caps stay the sub's own. */
    assert.doesNotMatch(rules(sectionCss, '.sov-card__sub--provenance'), /font-size|letter-spacing|text-transform/);
    assert.match(rules(sectionCss, '.sov-card__sub'), /color:\s*var\(--color-text-muted\)/, 'the default sub stays muted grey');
    /* --color-provenance is a real token in light and dark. */
    const light = /--color-provenance:\s*([^;]+);/.exec(code(themeCss));
    assert.ok(light, 'theme.css defines --color-provenance');
    assert.equal([...code(themeCss).matchAll(/--color-provenance:\s*[^;]+;/g)].length >= 2, true, 'and redefines it for the dark theme');
});

test('the Calling workspace passes the tone for its scope and as-of subs only', () => {
    const source = jsx(followUps);
    assert.match(source, /sub="Within your access · India time" subTone="provenance"/, 'Customer context: the access scope');
    assert.match(source, /sub=\{queueScope\} subTone="provenance"/, 'My queue: the scope line');
    assert.match(source, /sub=\{`Business date \$\{calendarLabel\(workData\?\.business_date \|\| businessDay\(\)\)\} · India time`\} subTone="provenance"/,
        "Today's work: the business date");
    /* DESIGN-R4-G3-FU1: the Kitty callbacks KPI's register window is the fourth. */
    assert.match(source, /sub="This month's register" subTone="provenance"/, 'Kitty callbacks: the register window');
    /* DESIGN-R4-G3-FU3: the Call panel's sub states WHICH task and WHICH
       clock, so it is provenance too — the fifth and last on this page. */
    assert.match(source, /sub=\{selectedTaskId \? `Task [^`]*India time` : 'India time'\} subTone="provenance"/,
        'Call panel: the task and the clock');
    assert.equal([...source.matchAll(/subTone="provenance"/g)].length, 5, 'exactly those five');
    /* Ordering is not provenance: the remarks sub stays muted (the item says so). */
    const remarks = source.indexOf('sub="Newest first · earlier remarks stay"');
    assert.ok(remarks > 0, 'the Previous remarks sub is unchanged');
    assert.doesNotMatch(source.slice(remarks, remarks + 120), /subTone/, 'and takes no tone');
});

test('the rendered page shows the ice tone on the queue scope line', () => {
    const html = page();
    assert.match(subOf(html, 'My queue'), /class="sov-card__sub sov-card__sub--provenance"/);
    /* DESIGN-R4-G3-FU3: the Call panel's sub says which task is open and which
       clock its times are in, which is provenance, so it reads ice-blue too. */
    assert.match(subOf(html, 'Call panel'), /class="sov-card__sub sov-card__sub--provenance"/);
});

test('the rendered call panel shows the ice tone on the Customer context scope', () => {
    /* A task opened from elsewhere (Customer 360's "Log a call") selects it, so
       the call panel and its Customer context card render. */
    const html = page({ taskId: 4821 });
    assert.match(subOf(html, 'Customer context'), /class="sov-card__sub sov-card__sub--provenance"/);
    assert.match(subOf(html, 'Previous remarks'), /class="sov-card__sub"/, 'the ordering sub next to it stays muted');
});

/* ─── D-tokens-16: touch targets ─────────────────────────────────────────── */

test('the collapse toggle and the compact pager are 44 x 44 on tablets and coarse pointers', () => {
    const touch = media(sectionCss, '(max-width: 1024px), (pointer: coarse)');
    for (const selector of ['.sov-card__toggle', '.sov-pager__btn']) {
        const rule = new RegExp(`${escape(selector)}\\s*\\{([^}]*)\\}`).exec(touch);
        assert.ok(rule, `${selector} is in the touch block`);
        assert.match(rule[1], /min-height:\s*var\(--touch-target\)/, `${selector} is a full touch target tall`);
        assert.match(rule[1], /min-width:\s*var\(--touch-target\)/, `${selector} is a full touch target wide`);
    }
    /* The narrow phone-only block is gone: a tablet is not a wide phone. */
    assert.equal(code(sectionCss).includes('@media (max-width: 767px)'), false, 'no phone-only touch block remains');
    /* The toggle keeps its height at every width, mouse included: its base
       rule, read with the touch block cut away, still sets the height. */
    const desktopOnly = code(sectionCss).split('@media (max-width: 1024px), (pointer: coarse)')[0];
    assert.match(rules(desktopOnly, '.sov-card__toggle'), /min-height:\s*var\(--touch-target\)/);
    assert.match(code(responsiveCss), /--touch-target:\s*var\(--touch-target-min\)/, '--touch-target is the 44px minimum');
});

test('a nested nav head is the canvas 36px child row, and a touch target on touch', () => {
    /* A rule of its own, not a declaration folded into the grouped colour rule
       (which names four selectors and must not set a height for the others). */
    assert.match(code(shellCss), /(?:^|})\s*\.sb-subgroup-head\s*\{\s*min-height:\s*var\(--control-height-sm\);\s*\}/,
        '.sb-subgroup-head has its own min-height rule');
    assert.match(code(themeCss), /--control-height-sm:\s*2\.25rem/, '--control-height-sm is 36px');
    /* Touch widths still raise every nav row, this one included, to 44px; that
       block sits after the new rule, so it wins at the same specificity. */
    const touch = media(shellCss, '(max-width: 1024px)');
    assert.match(touch, /\.sb-subgroup-head\s*\{[^}]*min-height:\s*var\(--touch-target\)/);
    assert.ok(code(shellCss).indexOf('.sb-subgroup-head {') < code(shellCss).indexOf('@media (max-width: 1024px)'),
        'the desktop rule is declared before the touch block');
});

/* ── DESIGN-R4-G3-FU3: the same rule on the three other pages ─────── */

test('scope, range and as-of section subs carry the provenance tone app-wide', () => {
    /* OQ-18 settled the rule: a sub that states SCOPE, AS-OF or SOURCE reads
       ice-blue; a sub that states ordering or an instruction stays muted. Each
       conversion is pinned by a read of its own file, so none of them can be
       undone quietly. */
    const insights = jsx(read('src/pages/Dashboard.jsx'));
    assert.match(insights, /id="dbx-insights"[\s\S]{0,240}?subTone="provenance"/,
        'Business Insights: the applied range, the target month and IST');
    const showrooms = jsx(read('src/pages/sales/SalesShowroomRangeSection.jsx'));
    assert.match(showrooms, /id="sov-showrooms"[\s\S]{0,320}?subTone="provenance"/,
        'Showroom Performance: the showroom count, the range and IST');
    const salesDashboard = jsx(read('src/pages/sales/SalesDashboard.jsx'));
    assert.match(salesDashboard, /id="sov-cats"[\s\S]{0,200}?subTone="provenance"/,
        'Category Mix: the applied range and IST');
    /* Instruction subs stay muted: these three say what to do, not what the
       figures cover, so the tone would be wrong on them. */
    for (const file of ['src/pages/stock/StockCategoryNorms.jsx', 'src/pages/stock/StockNorms.jsx']) {
        const source = jsx(read(file));
        for (const match of source.matchAll(/sub=\{?["'`][^"'`]*["'`]\}?/g)) {
            const after = source.slice(match.index + match[0].length, match.index + match[0].length + 60);
            if (/Your reason is recorded/.test(match[0])) {
                assert.doesNotMatch(after, /subTone/, `${file}: an instruction sub takes no tone`);
            }
        }
    }
});
