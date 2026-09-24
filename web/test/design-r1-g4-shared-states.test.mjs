/* Design cleanup DESIGN-R1-G4 — shared table states, section headings and the
 * norm coverage interim helper, rendered on the server with the repo's esbuild
 * (CSS as empty, React bundled in). Nothing is written to disk.
 *
 *   D-Calling-workspace-deskto-7 / D-Calling-workspace-mobile-8
 *     AppPagination `unknown` prints "Not available" for pages, records and
 *     the page, and disables every page button. AppDataTable passes it while
 *     the first load runs and whenever the load failed, so a missing count
 *     never reads 0; the retry button stays the only working control.
 *     Loaded-and-empty keeps the real 0.
 *   D-Main-Dashboard-desktop-1-17 / D-Main-Dashboard-mobile-39-23
 *     SectionCard's toggle sits inside an <h2 class="sov-card__heading">
 *     (headingLevel changes it), is named by the title alone and described by
 *     the sub note, and keeps aria-expanded / aria-controls.
 *   D-Norm-coverage-to-order-t-5
 *     coverageInterim() finds interim completeness from the warning or a row
 *     and names the showrooms by code.
 *
 *   node --test web/test/design-r1-g4-shared-states.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppPagination } from './src/components/shared/AppPagination.jsx';
import { AppDataTable } from './src/components/shared/AppDataTable.jsx';
import { SectionCard } from './src/components/shared/SectionCard.jsx';
import { coverageInterim } from './src/pages/stock/components/NormCoverageSection.jsx';
export { coverageInterim };
export const pager = (props) => renderToStaticMarkup(createElement(AppPagination, props));
export const table = (props) => renderToStaticMarkup(createElement(AppDataTable, {
    caption: 'QA records',
    columns: [{ key: 'name', header: 'Name' }],
    ...props,
}));
export const card = (props) => renderToStaticMarkup(
    createElement(SectionCard, { id: 'qa-section', title: 'Sales by Category', ...props },
        createElement('p', null, 'Section body')));
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(here, '..'), loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { pager, table, card, coverageInterim } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const footerOf = (html) => html.slice(html.indexOf('<nav class="app-pagination'));
const buttons = (html) => [...html.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]);
const enabled = (tags) => tags.filter((tag) => !/\sdisabled=""/.test(tag));
const pagination = { page: 1, pageCount: 0, totalRecords: 0, onChange: () => {} };

test('AppPagination unknown: Not available for every count, no page number, every button disabled', () => {
    const html = pager({ unknown: true, page: 1, pageCount: 0, totalRecords: 0, onChange: () => {} });
    const words = text(html);
    assert.match(words, /Total pages: Not available \| Records: Not available/);
    assert.match(words, /Page Not available/);
    assert.doesNotMatch(words, /\b0\b/, 'no zero anywhere in an unknown pager');
    assert.doesNotMatch(words, /—/, 'missing counts never use an em dash');
    assert.match(html, /Page not known yet/, 'screen readers hear that the page is not known');
    assert.match(html, /data-count-unknown="true"/);
    const tags = buttons(html);
    assert.equal(tags.length, 4);
    assert.deepEqual(enabled(tags), [], 'every page button is disabled');
});

test('AppPagination unknown hides even supplied counts; known counts render as before', () => {
    const hidden = text(pager({ unknown: true, page: 2, pageCount: 3, totalRecords: 40, onChange: () => {} }));
    assert.match(hidden, /Total pages: Not available \| Records: Not available/);
    assert.doesNotMatch(hidden, /40|Page 2/);
    const known = text(pager({ page: 2, pageCount: 3, totalRecords: 40, onChange: () => {} }));
    assert.match(known, /Total pages: 3 \| Records: 40/);
    assert.match(known, /Page 2/);
    const empty = text(pager({ page: 1, pageCount: 0, totalRecords: 0, onChange: () => {} }));
    assert.match(empty, /Total pages: 0 \| Records: 0/, 'a loaded empty list keeps its real 0');
});

test('AppDataTable loading with no rows: the pager count is unknown, never 0', () => {
    const html = table({ loading: true, rows: [], pagination });
    const footer = text(footerOf(html));
    assert.match(footer, /Total pages: Not available \| Records: Not available/);
    assert.doesNotMatch(footer, /Records: 0|Total pages: 0|Page 0/);
});

test('AppDataTable error: unknown pager, retry is the only working control', () => {
    const html = table({ error: 'Synthetic outage.', onRetry: () => {}, rows: [], pagination: { page: 1, pageCount: 2, totalRecords: 20, onChange: () => {} } });
    assert.match(html, /Could not load records/);
    assert.match(html, /Synthetic outage\./);
    const footer = text(footerOf(html));
    assert.match(footer, /Total pages: Not available \| Records: Not available/, 'a failed load never shows a count');
    assert.doesNotMatch(footer, /\b(0|2|20)\b/);
    const live = enabled(buttons(html));
    assert.equal(live.length, 1, 'only the retry button is enabled');
    assert.match(html, />Try again</);
});

test('AppDataTable loaded: an empty list keeps 0 and rows keep their counts', () => {
    const empty = text(footerOf(table({ rows: [], pagination })));
    assert.match(empty, /Total pages: 0 \| Records: 0/);
    assert.match(empty, /Page 0/);
    const loaded = text(footerOf(table({ rows: [{ id: 1, name: 'Row one' }], pagination: { page: 1, pageCount: 1, totalRecords: 1, onChange: () => {} } })));
    assert.match(loaded, /Total pages: 1 \| Records: 1/);
    const refreshing = text(footerOf(table({ loading: true, rows: [{ id: 1, name: 'Row one' }], pagination: { page: 1, pageCount: 1, totalRecords: 1, onChange: () => {} } })));
    assert.match(refreshing, /Records: 1/, 'a load with rows already shown keeps the known count');
});

test('SectionCard: the toggle sits inside an h2 heading, named by the title alone', () => {
    const html = card({ sub: '01-Sep-2026 – 20-Sep-2026' });
    const heading = html.match(/<h2 class="sov-card__heading"[^>]*>([\s\S]*?)<\/h2>/);
    assert.ok(heading, 'an h2.sov-card__heading wraps the header toggle');
    assert.match(heading[1], /<button[^>]*class="sov-card__toggle"/);
    const button = heading[1].match(/<button[^>]*>/)[0];
    assert.match(button, /aria-expanded="true"/);
    assert.match(button, /aria-controls="qa-section"/);
    const labelledBy = button.match(/aria-labelledby="([^"]+)"/)[1];
    const describedBy = button.match(/aria-describedby="([^"]+)"/)[1];
    assert.match(html, new RegExp(`<span class="sov-card__title" id="${labelledBy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">Sales by Category</span>`));
    assert.match(html, new RegExp(`<span class="sov-card__sub" id="${describedBy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">01-Sep-2026 – 20-Sep-2026</span>`));
    /* DESIGN-R1-G4-FU1 / DESIGN-R2-G4-FU5: the heading reset moved out of an
       inline style into section-card.css, so the markup carries no style
       attribute and the reset is asserted against the stylesheet instead. */
    assert.doesNotMatch(heading[0], /style=/, 'the heading carries no inline style any more');
    const sectionCardCss = fs.readFileSync(new URL('../src/anvatrix/section-card-bridge.css', import.meta.url), 'utf8');
    const headingRule = sectionCardCss.match(/\.sov-card__head\s*>\s*\.sov-card__heading\s*\{([^}]*)\}/);
    assert.ok(headingRule, 'section-card.css resets the heading');
    for (const declaration of ['display: grid', 'min-width: 0', 'margin: 0', 'padding: 0', 'font: inherit',
        'line-height: inherit', 'letter-spacing: inherit', 'text-transform: inherit', 'color: inherit']) {
        assert.ok(headingRule[1].includes(declaration), `the heading reset keeps ${declaration}`);
    }
});

test('SectionCard: headingLevel changes the level; no sub means no description', () => {
    assert.match(card({ headingLevel: 3 }), /<h3 class="sov-card__heading"/);
    assert.match(card({ headingLevel: 'x' }), /<h2 class="sov-card__heading"/, 'an invalid level falls back to h2');
    assert.match(card({ headingLevel: 9 }), /<h2 class="sov-card__heading"/);
    const plain = card({});
    assert.doesNotMatch(plain.match(/<button[^>]*>/)[0], /aria-describedby/);
    assert.match(card({ defaultOpen: false }), /<h2 class="sov-card__heading"[^>]*><button[^>]*aria-expanded="false"/, 'a closed card keeps its heading');
});

test('coverageInterim: warning or row marks interim; codes come from the warning branch ids', () => {
    assert.deepEqual(coverageInterim(null), { interim: false, codes: [], message: '' });
    const verified = { coverage_warnings: [{ code: 'BRANCH_NOT_TRADING', branch_ids: [9], message: 'x' }], branches: [{ id: 4, code: 'N18' }],
        rows: [{ branch_id: 4, branch_code: 'N18', source_coverage_state: 'complete' }] };
    assert.equal(coverageInterim(verified).interim, false, 'complete stock is not interim');
    const warned = { coverage_warnings: [{ code: 'STOCK_SOURCE_INTERIM', branch_ids: [4, 5], message: 'Interim message.' }],
        branches: [{ id: 4, code: 'N18' }, { id: 5, code: 'KHO' }], rows: [] };
    assert.deepEqual(coverageInterim(warned), { interim: true, codes: ['N18', 'KHO'], message: 'Interim message.' });
    const rowOnly = { coverage_warnings: [], branches: [], rows: [
        { branch_id: 4, branch_code: 'N18', source_coverage_state: 'interim' },
        { branch_id: 4, branch_code: 'N18', source_coverage_state: 'interim' },
    ] };
    assert.deepEqual(coverageInterim(rowOnly), { interim: true, codes: ['N18'], message: '' }, 'an interim row alone is interim; codes are unique');
});
