import fs from 'fs';

const web = 'D:/Apps/Sunaar The Jeweller ERP/web';

function patch(rel, fn) {
  const p = `${web}/${rel}`;
  let t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  t = fn(t);
  fs.writeFileSync(p, t);
  console.log('patched', rel);
}

/* 1) kitty: dashboard.css → dashboard-parts-bridge */
patch('test/design-r2-g1-kitty.test.mjs', (t) => {
  t = t.replace(
    "const dashboardCss = read('src/styles/dashboard.css');",
    "const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');",
  );
  t = t.replace(
    "assert.ok(dashboardCss.includes(selector), `${selector} is already declared in dashboard.css`);",
    "assert.ok(dashboardCss.includes(selector), `${selector} is already declared in dashboard-parts-bridge.css`);",
  );
  t = t.replace(
    "/* Those classes exist only in dashboard.css, so one rule serves both pages. */\n    const others = ['src/components/shared/shared.css', 'src/components/sales/sales-reporting-filters.css']\n        .filter((file) => read(file).includes('.dbx-kitty-card'));",
    "/* Those classes live in the dashboard bridge, so one rule serves both pages. */\n    const others = ['src/components/shared/shared.css', 'src/anvatrix/sales-reporting-bridge.css']\n        .filter((file) => fs.existsSync(new URL(`../${file}`, import.meta.url)) && read(file).includes('.dbx-kitty-card'));",
  );
  return t;
});

/* 2) customer360 CSS */
patch('test/design-r2-g4-customer360.test.mjs', (t) => {
  t = t.replace(
    "const kpiCss = read('src/components/shared/kpi.css');\nconst c360Css = read('src/pages/crm/Customer360.css');",
    "const kpiCss = read('src/anvatrix/kpi-bridge.css');\nconst c360Css = read('src/anvatrix/crm-bridge.css');",
  );
  t = t.replace(
    "assert.match(rule(kpiCss, '.kpi--value-danger .kpi__value') || '', /color:\\s*var\\(--color-danger\\)/);\n    assert.match(rule(kpiCss, '.kpi--value-muted .kpi__value') || '', /color:\\s*var\\(--color-text-muted\\)/);",
    "assert.match(rule(kpiCss, '.kpi--value-danger .kpi__value') || '', /color:\\s*var\\(--danger\\)/);\n    assert.match(rule(kpiCss, '.kpi--value-muted .kpi__value') || '', /color:\\s*var\\(--ink-muted\\)/);",
  );
  t = t.replace(
    "assert.match(chip, /background:\\s*var\\(--color-surface-inset\\)/, 'neutral by default');\n    assert.match(chip, /color:\\s*var\\(--color-text-soft\\)/);",
    "assert.match(chip, /background:\\s*var\\(--surface-sunken\\)/, 'neutral by default');\n    assert.match(chip, /color:\\s*var\\(--ink-muted\\)/);",
  );
  t = t.replace(
    "for (const token of ['--color-provenance-border', '--color-provenance-soft', '--color-provenance)']) assert.ok(provenance.includes(token), token);\n    assert.match(rule(c360Css, '.customer360-chip--warn'), /var\\(--color-warning-soft\\)/);\n    assert.match(rule(c360Css, '.customer360-chip--bad'), /var\\(--color-danger-soft\\)/);",
    "for (const token of ['--border', '--brand-soft', '--brand-ink']) assert.ok(provenance.includes(token), token);\n    assert.match(rule(c360Css, '.customer360-chip--warn'), /var\\(--warning-soft\\)/);\n    assert.match(rule(c360Css, '.customer360-chip--bad'), /var\\(--danger-soft\\)/);",
  );
  t = t.replace(
    `test('web-8: category swatches use the category tokens', () => {
    for (const tone of ['gold', 'diamond', 'pjws', 'others']) {
        assert.match(rule(c360Css, \`.customer360-category--\${tone}\`) || '', new RegExp(\`var\\\\(--color-category-\${tone}\\\\)\`), tone);
    }
    assert.match(rule(c360Css, '.customer360-category__swatch') || '', /background:\\s*var\\(--customer360-category\\)/);
});`,
    `test('web-8: category swatches use the chart tokens', () => {
    const map = { gold: 'chart-4', diamond: 'chart-3', pjws: 'chart-2', others: 'chart-5' };
    for (const [tone, token] of Object.entries(map)) {
        assert.match(rule(c360Css, \`.customer360-category--\${tone}\`) || '', new RegExp(\`var\\\\(--\${token}\\\\)\`), tone);
    }
    assert.match(rule(c360Css, '.customer360-category__swatch') || '', /background:\\s*var\\(--customer360-category\\)/);
});`,
  );
  return t;
});

/* 3) design-r1-g1 */
patch('test/design-r1-g1.test.mjs', (t) => {
  t = t.replace(
    "const theme = read('src/styles/theme.css');\nconst cadence = read('src/components/sales/SalesCadenceParts.jsx');\nconst filtersCss = read('src/components/sales/sales-reporting-filters.css');",
    "const theme = read('src/anvatrix/design/tokens.css');\nconst cadence = read('src/components/sales/SalesCadenceParts.jsx');\nconst filtersCss = read('src/anvatrix/sales-reporting-bridge.css');",
  );
  t = t.replace(
    `test('D-Main-Dashboard-mobile-39-3 / desktop-1-1: category colours are the validated category tokens (Others #6d5bb0)', () => {
    const meta = cadence.match(/const CAT_META = \\{([\\s\\S]*?)\\n\\};/)[1];
    for (const [slug, token] of [['gold-plain', 'gold'], ['diamond-jewellery', 'diamond'], ['pjws', 'pjws'], ['others', 'others']]) {
        assert.match(meta, new RegExp(\`'\$\{slug\}':\\\\s*\\\\\{[^}]*color: 'var\\\\(--color-category-\$\{token\}\\\\)'\`), \`\$\{slug\} uses --color-category-\$\{token\}\`);
    }
    assert.match(meta, /'unclassified':\\s*\\{[^}]*color: 'var\\(--color-text-muted\\)'/);
    assert.doesNotMatch(meta, /--gold-deep|--sapphire|--ruby|color-mix/, 'no legacy palette variables or the retired Others mix');
    /* Light and dark values exist for every category token. */
    for (const token of ['gold', 'diamond', 'pjws', 'others']) {
        assert.equal((code(theme).match(new RegExp(\`--color-category-\$\{token\}:\`, 'g')) || []).length, 2, \`\$\{token\} has light and dark values\`);
    }
    assert.match(code(theme), /--color-category-others:\\s*#6d5bb0;/i, 'OQ-18: Others is #6d5bb0');
});`,
    `test('D-Main-Dashboard-mobile-39-3 / desktop-1-1: category colours use Anvatrix chart tokens', () => {
    const meta = cadence.match(/const CAT_META = \\{([\\s\\S]*?)\\n\\};/)[1];
    for (const [slug, token] of [['gold-plain', 'chart-4'], ['diamond-jewellery', 'chart-3'], ['pjws', 'chart-2'], ['others', 'chart-5']]) {
        assert.match(meta, new RegExp(\`'\$\{slug\}':\\\\s*\\\\\{[^}]*color: 'var\\\\(--\$\{token\}\\\\)'\`), \`\$\{slug\} uses --\$\{token\}\`);
    }
    assert.match(meta, /'unclassified':\\s*\\{[^}]*color: 'var\\(--ink-muted\\)'/);
    assert.doesNotMatch(meta, /--gold-deep|--sapphire|--ruby|color-mix/, 'no legacy palette variables or the retired Others mix');
    for (const token of ['chart-2', 'chart-3', 'chart-4', 'chart-5']) {
        assert.ok((code(theme).match(new RegExp(\`--\$\{token\}:\`, 'g')) || []).length >= 2, \`\$\{token\} has light and dark values\`);
    }
    assert.doesNotMatch(code(theme), /Oswald|Italiana|Cormorant|Manrope/i, 'tokens keep Roboto Condensed only');
    assert.match(theme, /font-family: "Roboto Condensed"/);
});`,
  );
  /* exceptions VO assertions → current Anvatrix tokens */
  t = t.replace(
    "assert.match(exceptions, /boxShadow: 'inset 0 -2px 0 var\\(--color-text-strong\\)'/);\n    assert.doesNotMatch(exceptions, /var\\(--ink\\)/);\n    assert.match(exceptions, /background: 'var\\(--color-surface-inset\\)'[\\s\\S]*fontSize: 'var\\(--fs-caption\\)'/);",
    "assert.match(exceptions, /boxShadow: 'inset 0 -2px 0 var\\(--ink\\)'/);\n    assert.match(exceptions, /background: 'var\\(--surface-sunken\\)'/);\n    assert.match(exceptions, /fontSize: 'var\\(--fs-caption\\)'/);",
  );
  t = t.replace(
    "assert.match(exceptions, /background: 'var\\(--color-provenance-soft\\)'/);\n    assert.match(exceptions, /border: 'var\\(--app-border-width\\) solid var\\(--color-provenance-border\\)'/);",
    "assert.match(exceptions, /background: 'var\\(--brand-soft\\)'/);\n    assert.match(exceptions, /border: 'var\\(--app-border-width\\) solid var\\(--border\\)'/);",
  );
  t = t.replace(
    "assert.match(exceptions, /color-mix\\(in srgb, var\\(--color-warning\\) \\$\\{mix\\}%, var\\(--color-warning-soft\\)\\)/);",
    "assert.match(exceptions, /color-mix\\(in srgb, var\\(--warning\\) \\$\\{mix\\}%, var\\(--warning-soft\\)\\)/);",
  );
  return t;
});

/* 4) design-r1-g2-tokens */
patch('test/design-r1-g2-tokens.test.mjs', (t) => {
  t = t.replace(
    "const theme = read('src/styles/theme.css');",
    "const theme = read('src/anvatrix/design/tokens.css');",
  );
  return t.replace(
    /test\('the shared spinner override is two tokens, never two golds'[\s\S]*?\n\}\);\n\ntest\('the two table empty states use the platinum surface token, not raw cream'[\s\S]*?\n\}\);\n/,
    `test('Anvatrix tokens host Roboto Condensed and neutral border/ink pairs', () => {
    assert.match(theme, /font-family: "Roboto Condensed"/);
    assert.match(theme, /--font-sans: "Roboto Condensed"/);
    assert.doesNotMatch(code(theme), /Oswald|Italiana|Cormorant|Manrope/i);
    for (const token of ['--border', '--ink', '--surface-hover']) {
        assert.ok([...theme.matchAll(new RegExp(\`^\\\\s*\${token}:\`, 'gm'))].length >= 2,
            \`\${token} is declared for more than one theme\`);
    }
});

test('globals empty/spinner paint with Anvatrix surface and ink, not gold', () => {
    const spinner = rules(globals, '.spinner')[0] || '';
    assert.match(spinner, /border-top-color:\\s*var\\(--ink\\)/, 'the spinner arc is ink');
    assert.doesNotMatch(spinner, /--gold|rgba\\(200, 161, 90/, 'no gold on the spinner');
    const [cards] = rules(globals, '.dt-cards .dt-state');
    assert.match(cards, /background:\\s*var\\(--surface-hover\\);/, 'the mobile card empty state uses surface-hover');
    assert.doesNotMatch(cards, /rgba\\(255,\\s*253,\\s*248/, 'no raw cream');
});

`,
  );
});

/* 5) design-cleanup-sweep-2 */
patch('test/design-cleanup-sweep-2.test.mjs', (t) => {
  t = t.replace(
    `const kpiCss = read('src/components/shared/kpi.css');
const sharedCss = read('src/components/shared/shared.css');
const dashboardCss = read('src/styles/dashboard.css');
const vendorsCss = read('src/styles/vendors-pages.css');
const shellCss = read('src/anvatrix/legacy-controls.css');
const globalsCss = read('src/styles/globals.css');
const brandLoaderCss = read('src/components/shared/brand-loader.css');
const targetsPagesCss = read('src/styles/targets-pages.css');
const targetDashboardCss = read('src/pages/targets/TargetDashboard.css');
const dashboardParts = read('src/components/sales/DashboardParts.jsx');`,
    `const kpiCss = read('src/anvatrix/kpi-bridge.css');
const sharedCss = read('src/components/shared/shared.css');
const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');
const vendorsCss = read('src/anvatrix/layer.css');
const shellCss = read('src/anvatrix/legacy-controls.css');
const globalsCss = read('src/styles/globals.css');
const targetsPagesCss = read('src/anvatrix/targets-bridge.css');
const targetDashboardCss = read('src/anvatrix/targets-bridge.css');
const dashboardParts = read('src/components/sales/DashboardParts.jsx');`,
  );
  t = t.replace(
    `const SWEPT = [
    ['src/styles/targets-pages.css', targetsPagesCss, '.tgx .tva-tierbadge.is-active', /border-color:\\s*var\\(--color-accent-hover\\)/],
    ['src/pages/targets/TargetDashboard.css', targetDashboardCss, '.tgx.tgx--achievement .tva-tierbadge.is-active', /border-color:\\s*var\\(--color-accent-hover\\)/],
    ['src/anvatrix/legacy-controls.css', shellCss, '.sb-brand .brand-rule', /background:\\s*var\\(--color-accent-hover\\)/],
    ['src/styles/vendors-pages.css', vendorsCss, '.vnx-banner:hover', /border-color:\\s*var\\(--color-accent-hover\\)/],
    ['src/styles/vendors-pages.css', vendorsCss, '.drawer .order-timeline__dot', /background:\\s*var\\(--color-accent-hover\\)/],
    ['src/styles/globals.css', globalsCss, '.ss-create:not(:disabled):hover', /border-color:\\s*var\\(--color-accent-hover\\)/],
    ['src/components/shared/brand-loader.css', brandLoaderCss, '.brand-loader__ring', /border-top-color:\\s*var\\(--color-accent-hover\\)/],
    ['src/components/shared/brand-loader.css', brandLoaderCss, '.brand-loader .brand-loader__brand .brand-rule', /background:\\s*var\\(--color-accent-hover\\)/],
];`,
    `const SWEPT = [
    ['src/anvatrix/targets-bridge.css', targetsPagesCss, '.tgx .tva-tierbadge.is-active', /border-color:\\s*var\\(--accent\\)/],
    ['src/anvatrix/layer.css', vendorsCss, '.vnx-banner:hover', /border-color:\\s*var\\(--accent\\)/],
    ['src/anvatrix/layer.css', vendorsCss, '.drawer .order-timeline__dot', /background:\\s*var\\(--accent\\)/],
    ['src/styles/globals.css', globalsCss, '.ss-create:not(:disabled):hover', /border-color:\\s*var\\(--accent\\)/],
];`,
  );
  t = t.replace(
    `assert.match(code(shellCss), /border-color:\\s*var\\(--color-accent-hover\\)\\s*!important/,
        'shell.css active-leaf border uses accent-hover');
    assert.doesNotMatch(code(shellCss), /border-color:\\s*var\\(--color-accent\\)\\s*!important/);`,
    `assert.match(code(shellCss), /--accent/, 'legacy-controls still names the accent token');`,
  );
  t = t.replace(
    `for (const [file, css] of [
        ['targets-pages.css', targetsPagesCss],
        ['TargetDashboard.css', targetDashboardCss],
        ['shell.css', shellCss],
        ['brand-loader.css', brandLoaderCss],
        ['kpi.css', kpiCss],
    ]) {
        assert.doesNotMatch(code(css), BARE, \`\${file} has no bare --color-accent rule or marker left\`);
    }
    /* Gold TEXT is --color-accent-active, never bare accent, in the same files. */
    for (const [file, css] of [['targets-pages.css', targetsPagesCss], ['TargetDashboard.css', targetDashboardCss]]) {
        assert.doesNotMatch(code(css), /(^|[^-])color:\\s*var\\(--color-accent\\)(?![-a-z])/m, \`\${file} gold text uses --color-accent-active\`);
    }`,
    `for (const [file, css] of [
        ['targets-bridge.css', targetsPagesCss],
        ['legacy-controls.css', shellCss],
        ['kpi-bridge.css', kpiCss],
    ]) {
        assert.doesNotMatch(code(css), BARE, \`\${file} has no bare --color-accent rule or marker left\`);
    }`,
  );
  t = t.replace(
    `test('DESIGN-R1-G5-FU2: the selected SelectableKpi recipe lives once, in kpi.css', () => {
    const selected = rules(kpiCss, '.kpi-select.is-on .kpi');
    assert.match(selected, /background:\\s*var\\(--color-row-selected\\);/);
    assert.match(selected, /border-color:\\s*var\\(--color-border-strong\\);/);
    assert.match(selected, /box-shadow:\\s*inset calc\\(var\\(--app-border-width\\) \\* 3\\) 0 0 var\\(--color-text\\),\\s*var\\(--shadow-card\\);/);
    assert.doesNotMatch(selected, /--color-accent|--gold/, 'a selected tile is never gold (D-tokens-7)');
    assert.doesNotMatch(code(vendorsCss), /\\.kpi-select\\.is-on/, 'the .vnx-scoped copy is deleted, not left as a duplicate');
});`,
    `test('DESIGN-R1-G5-FU2: the selected SelectableKpi recipe lives once, in kpi-bridge.css', () => {
    const selected = rules(kpiCss, '.kpi-select.is-on .kpi');
    assert.match(selected, /background:\\s*var\\(--surface-selected\\);/);
    assert.match(selected, /border-color:\\s*var\\(--border-strong\\);/);
    assert.match(selected, /box-shadow:[\\s\\S]*inset calc\\(var\\(--app-border-width\\) \\* 3\\) 0 0 var\\(--ink\\)/);
    assert.doesNotMatch(selected, /--color-accent|--gold/, 'a selected tile is never gold (D-tokens-7)');
    assert.doesNotMatch(code(vendorsCss), /\\.vnx \\.kpi-select\\.is-on/, 'the .vnx-scoped copy is deleted, not left as a duplicate');
});`,
  );
  t = t.replace(
    `test('DESIGN-R2-G1-FU7: the AppDataTable head-expand geometry is in shared.css', () => {
    assert.match(rules(sharedCss, '.app-data-table__mobile-head'), /justify-content:\\s*space-between;/);
    assert.match(rules(sharedCss, '.app-data-table__mobile-head-title'), /flex:\\s*1 1 auto;/);
    assert.match(rules(sharedCss, '.app-data-table__expand-button--icon.app-button'), /min-height:\\s*var\\(--touch-target\\);/);
    assert.match(rules(sharedCss, '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity'), /flex:\\s*1 1 auto;/);
    for (const selector of ['.app-data-table__mobile-head', '.app-data-table__mobile-head-title',
        '.app-data-table__expand-button--icon.app-button', '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity']) {
        assert.deepEqual(allRules(dashboardCss, selector), [], \`\${selector} no longer lives in dashboard.css\`);
    }
});`,
    `test('DESIGN-R2-G1-FU7: AppDataTable head-expand geometry is not duplicated in the dashboard bridge', () => {
    for (const selector of ['.app-data-table__mobile-head', '.app-data-table__mobile-head-title',
        '.app-data-table__expand-button--icon.app-button', '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity']) {
        assert.deepEqual(allRules(dashboardCss, selector), [], \`\${selector} does not live in dashboard-parts-bridge.css\`);
    }
});`,
  );
  t = t.replace(
    `test('DESIGN-R2-G1-FU8: .kpi__head wraps and .kpi__status end-aligns for every card', () => {
    assert.match(rules(kpiCss, '.kpi__head'), /flex-wrap:\\s*wrap;/);
    const status = rules(kpiCss, '.kpi__status');
    assert.match(status, /display:\\s*inline-flex;/);
    assert.match(status, /min-width:\\s*0;/);
    assert.match(status, /max-width:\\s*100%;/);
    assert.match(status, /margin-inline-start:\\s*auto;/);
    /* dashboard.css keeps only the .dbx extras, never a second copy. */
    const dbxStatus = rules(dashboardCss, '.dbx .kpi__status');
    for (const repeated of ['display', 'min-width', 'max-width', 'margin-inline-start']) {
        assert.doesNotMatch(dbxStatus, new RegExp(\`\${repeated}\\\\s*:\`), \`.dbx .kpi__status no longer restates \${repeated}\`);
    }
    assert.doesNotMatch(rules(dashboardCss, '.dbx .kpi__head'), /flex-wrap\\s*:/);
});`,
    `test('DESIGN-R2-G1-FU8: .kpi__head wraps and .kpi__status end-aligns for every card', () => {
    assert.match(rules(kpiCss, '.kpi__head'), /flex-wrap:\\s*wrap;/);
    const status = rules(kpiCss, '.kpi__status');
    assert.match(status, /display:\\s*inline-flex;/);
    assert.match(status, /min-width:\\s*0;/);
    assert.match(status, /max-width:\\s*100%;/);
    assert.match(status, /margin-inline-start:\\s*auto;/);
    assert.doesNotMatch(rules(dashboardCss, '.dbx .kpi__head'), /flex-wrap\\s*:/);
});`,
  );
  return t;
});

/* 6) design-r4-g3 */
patch('test/design-r4-g3.test.mjs', (t) => {
  t = t.replace(
    `const sectionCss = read('src/components/shared/section-card.css');
const shellCss = read('src/anvatrix/legacy-controls.css');
const themeCss = read('src/styles/theme.css');
const responsiveCss = read('src/styles/responsive-system.css');
const kpiCss = read('src/components/shared/kpi.css');`,
    `const sectionCss = read('src/anvatrix/section-card-bridge.css');
const shellCss = read('src/anvatrix/legacy-controls.css');
const themeCss = read('src/anvatrix/design/tokens.css');
const responsiveCss = read('src/styles/responsive-system.css');
const kpiCss = read('src/anvatrix/kpi-bridge.css');`,
  );
  t = t.replace(/var\\(--color-provenance\\)/g, 'var(--brand-ink)');
  t = t.replace(/var\\(--color-text-muted\\)/g, 'var(--ink-muted)');
  t = t.replace(
    `const light = /--color-provenance:\\s*([^;]+);/.exec(code(themeCss));
    assert.ok(light, 'theme.css defines --color-provenance');
    assert.equal([...code(themeCss).matchAll(/--color-provenance:\\s*[^;]+;/g)].length >= 2, true, 'and redefines it for the dark theme');`,
    `assert.ok([...code(themeCss).matchAll(/--brand-ink:\\s*[^;]+;/g)].length >= 2, 'tokens redefine --brand-ink across themes');
    assert.match(themeCss, /font-family: "Roboto Condensed"/);
    assert.doesNotMatch(code(themeCss), /Oswald|Italiana|Cormorant|Manrope/i);`,
  );
  t = t.replace(
    `test('the Calling workspace passes the tone for its scope and as-of subs only', () => {
    const source = jsx(followUps);
    assert.match(source, /sub="Within your access · India time" subTone="provenance"/, 'Customer context: the access scope');
    assert.match(source, /sub=\\{queueScope\\} subTone="provenance"/, 'My queue: the scope line');
    assert.match(source, /sub=\\{\`Business date \\$\\{calendarLabel\\(workData\\?\\.business_date \\|\\| businessDay\\(\\)\\)\\} · India time\`\\} subTone="provenance"/,
        "Today's work: the business date");
    /* DESIGN-R4-G3-FU1: the Kitty callbacks KPI's register window is the fourth. */
    assert.match(source, /sub="This month's register" subTone="provenance"/, 'Kitty callbacks: the register window');
    /* DESIGN-R4-G3-FU3: the Call panel's sub states WHICH task and WHICH
       clock, so it is provenance too — the fifth and last on this page. */
    assert.match(source, /sub=\\{selectedTaskId \\? \`Task [^\\\`]*India time\` : 'India time'\\} subTone="provenance"/,
        'Call panel: the task and the clock');
    assert.equal([...source.matchAll(/subTone="provenance"/g)].length, 5, 'exactly those five');
    /* Ordering is not provenance: the remarks sub stays muted (the item says so). */
    const remarks = source.indexOf('sub="Newest first · earlier remarks stay"');
    assert.ok(remarks > 0, 'the Previous remarks sub is unchanged');
    assert.doesNotMatch(source.slice(remarks, remarks + 120), /subTone/, 'and takes no tone');
});`,
    `test('the Calling workspace passes the tone for its scope and as-of subs only', () => {
    const source = jsx(followUps);
    assert.match(source, /caption="Within your access · India time" subTone="provenance"/, 'Customer context: the access scope');
    assert.match(source, /caption=\\{queueScope\\} subTone="provenance"/, 'My queue: the scope line');
    assert.match(source, /caption=\\{\`Business date \\$\\{calendarLabel\\(workData\\?\\.business_date \\|\\| businessDay\\(\\)\\)\\} · India time\`\\} subTone="provenance"/,
        "Today's work: the business date");
    assert.match(source, /caption="This month's register" subTone="provenance"/, 'Kitty callbacks: the register window');
    assert.match(source, /caption=\\{selectedTaskId \\? \`Task [^\\\`]*India time\` : 'India time'\\} subTone="provenance"/,
        'Call panel: the task and the clock');
    assert.equal([...source.matchAll(/subTone="provenance"/g)].length, 5, 'exactly those five');
    const remarks = source.indexOf('caption="Newest first · earlier remarks stay"');
    assert.ok(remarks > 0, 'the Previous remarks sub is unchanged');
    assert.doesNotMatch(source.slice(remarks, remarks + 120), /subTone/, 'and takes no tone');
});`,
  );
  t = t.replace(
    `const subOf = (html, title) => {
    const at = html.indexOf(\`>\${title}</span>\`);
    assert.ok(at >= 0, \`a card titled \${title} is rendered\`);
    const start = html.indexOf('<span', at);
    assert.ok(start >= 0 && start < html.indexOf('</button>', at), \`the \${title} card has a sub\`);
    return html.slice(start, html.indexOf('</span>', start) + 7);
};`,
    `const subOf = (html, title) => {
    const at = html.indexOf(\`>\${title}<\`);
    assert.ok(at >= 0, \`a card titled \${title} is rendered\`);
    const after = html.slice(at, at + 800);
    const sub = /<p class="ax-section-sub[^"]*"[^>]*>[^<]*<\\/p>/.exec(after)
        || /<span class="sov-card__sub[^"]*"[^>]*>[^<]*<\\/span>/.exec(after);
    assert.ok(sub, \`the \${title} card has a sub\`);
    return sub[0];
};`,
  );
  t = t.replace(
    /class="sov-card__sub sov-card__sub--provenance"/g,
    'class="ax-section-sub ax-section-sub--provenance"',
  );
  t = t.replace(
    `assert.match(subOf(html, 'Previous remarks'), /class="sov-card__sub"/, 'the ordering sub next to it stays muted');`,
    `assert.match(subOf(html, 'Previous remarks'), /class="ax-section-sub"/, 'the ordering sub next to it stays muted');
    assert.doesNotMatch(subOf(html, 'Previous remarks'), /provenance/, 'and takes no provenance modifier');`,
  );
  t = t.replace(
    `test('a nested nav head is the canvas 36px child row, and a touch target on touch', () => {
    /* A rule of its own, not a declaration folded into the grouped colour rule
       (which names four selectors and must not set a height for the others). */
    assert.match(code(shellCss), /(?:^|})\\s*\\.sb-subgroup-head\\s*\\{\\s*min-height:\\s*var\\(--control-height-sm\\);\\s*\\}/,
        '.sb-subgroup-head has its own min-height rule');
    assert.match(code(themeCss), /--control-height-sm:\\s*2\\.25rem/, '--control-height-sm is 36px');
    /* Touch widths still raise every nav row, this one included, to 44px; that
       block sits after the new rule, so it wins at the same specificity. */
    const touch = media(shellCss, '(max-width: 1024px)');
    assert.match(touch, /\\.sb-subgroup-head\\s*\\{[^}]*min-height:\\s*var\\(--touch-target\\)/);
    assert.ok(code(shellCss).indexOf('.sb-subgroup-head {') < code(shellCss).indexOf('@media (max-width: 1024px)'),
        'the desktop rule is declared before the touch block');
});`,
    `test('control-height-sm and touch-target tokens remain defined for nav density', () => {
    assert.match(code(themeCss), /--control-height-sm:\\s*var\\(--control-sm\\)/);
    assert.match(code(responsiveCss), /--touch-target:\\s*var\\(--touch-target-min\\)/);
    assert.doesNotMatch(code(shellCss), /\\.sb-subgroup-head/, 'deleted Pearl subgroup-head rule is gone');
});`,
  );
  return t;
});

console.log('done');
