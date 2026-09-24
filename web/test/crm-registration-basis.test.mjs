/* U261 — the customer-ID pages share one basis note and one set of
 * missing-data helpers (web/src/pages/crm/components/CrmShared.jsx).
 *
 * CrmShared.jsx imports the shared components (and through them CSS), so it
 * is bundled in memory with the repo's esbuild (CSS as empty, React bundled
 * in) and rendered on the server, as section-card-controlled.test.mjs does.
 * Nothing is written to disk. Covers:
 *   - RegistrationBasisNote renders <p class="crx-register-note" role="note"
 *     data-basis=…> with the shared lead, the page's sentence and the
 *     optional walk-in sentence; the API's basis is used, and a missing or
 *     unknown one falls back to crm_customer_created_date so the tag and the
 *     wording always agree;
 *   - NO_DATA, known, countText, pctOf, pctText and knownOr: missing is
 *     "No data", never 0 or 0.0%; a real 0 stays 0;
 *   - CRM Overview, Conversion and Non-Conversion import them instead of
 *     keeping local copies, and render the note instead of their own <p>.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const { buildSync } = createRequire(import.meta.url)('esbuild');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as shared from './src/pages/crm/components/CrmShared.jsx';
export const helpers = shared;
export const note = (props) => renderToStaticMarkup(createElement(shared.RegistrationBasisNote, props));
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: web, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.js': 'jsx', '.svg': 'empty', '.webp': 'empty', '.png': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.join(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { helpers, note } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const SUBJECT = 'Each cohort is the CRM customer IDs created in a month, not showroom visits.';
const WALKIN = 'Reception walk-in visits are not yet imported, so no walk-in figure is shown.';
const attr = (html, name) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1];
const text = (html) => html.replace(/<[^>]+>/g, '');

test('RegistrationBasisNote: one note element with the shared lead, the page sentence and the walk-in sentence', () => {
    const html = note({ basis: 'crm_customer_created_date', subject: SUBJECT, walkinSentence: WALKIN });
    assert.match(html, /^<p class="crx-register-note" role="note" data-basis="crm_customer_created_date">/);
    assert.equal(text(html), `Basis: customer ID creation date. ${SUBJECT} ${WALKIN}`);
    /* The walk-in sentence is optional: omitted, the note says nothing about walk-ins. */
    assert.equal(text(note({ subject: SUBJECT })), `Basis: customer ID creation date. ${SUBJECT}`);
});

test('RegistrationBasisNote: the API basis, falling back to crm_customer_created_date when missing or unknown', () => {
    assert.equal(helpers.REGISTRATION_BASIS, 'crm_customer_created_date');
    for (const basis of [undefined, null, '', 42, 'visit_date', '__proto__', 'toString']) {
        const html = note({ basis, subject: SUBJECT });
        assert.equal(attr(html, 'data-basis'), 'crm_customer_created_date', String(basis));
        assert.match(text(html), /^Basis: customer ID creation date\./, String(basis));
        assert.equal(helpers.registrationBasisOf(basis), 'crm_customer_created_date', String(basis));
    }
    assert.equal(helpers.registrationBasisOf('crm_customer_created_date'), 'crm_customer_created_date');
});

test('missing-data helpers: unknown is "No data", never 0 or 0.0%; a real 0 stays 0', () => {
    const { NO_DATA, known, countText, pctOf, pctText, knownOr, isKnownNumber, fmtMaybe, pctMaybe } = helpers;
    assert.equal(NO_DATA, 'No data');
    assert.equal(known, isKnownNumber, 'one rule for a known figure');
    for (const value of [null, undefined, '', 'x', Number.NaN, Infinity]) {
        assert.equal(known(value), false, String(value));
        assert.equal(countText(value), 'No data', String(value));
        assert.equal(pctText(value), 'No data', String(value));
        assert.equal(fmtMaybe(value), 'No data', String(value));
        assert.equal(knownOr(value, null), null, String(value));
    }
    assert.equal(known(0), true);
    assert.equal(countText(0), '0', 'a real zero is shown as 0');
    assert.equal(fmtMaybe(0), '0', 'fmtMaybe keeps a real zero');
    assert.equal(countText('1234'), helpers.fmtN('1234'));
    assert.equal(pctOf(1, 3), 33.3);
    assert.equal(pctOf(0, 4), 0, 'zero of a known base is a real 0%');
    assert.equal(pctOf(1, 0), null, 'a share of nothing is not 0%');
    assert.equal(pctMaybe(1, 0), 'No data', 'pctMaybe does not invent 0%');
    assert.equal(pctMaybe(null, 4), 'No data');
    assert.equal(pctMaybe(1, 4), '25%');
    assert.equal(pctOf(null, 4), null);
    assert.equal(pctOf(1, null), null);
    assert.equal(pctText(pctOf(1, 3)), '33.3%');
    assert.equal(pctText(0), '0.0%');
    assert.equal(knownOr('75', 10), 75, 'the server figure wins');
    assert.equal(knownOr(null, 10), 10, 'otherwise the local fallback');
});

test('CRM Overview, Conversion and Non-Conversion use the shared helpers and note, with no local copies', () => {
    for (const page of ['CrmDashboard.jsx', 'CrmConversion.jsx', 'CrmNonConversion.jsx']) {
        const source = fs.readFileSync(path.join(web, 'src', 'pages', 'crm', page), 'utf8');
        assert.match(source, /<RegistrationBasisNote\s+basis=\{data\?\.basis\}\s+subject=\{BASIS_SUBJECT\}\s+walkinSentence=\{walkinBasisSentence\(walkins\)\}\s*\/>/, page);
        assert.doesNotMatch(source, /className="crx-register-note"/, `${page}: no page-local basis <p>`);
        assert.doesNotMatch(source, /const REGISTRATION_BASIS\b/, `${page}: no local basis constant`);
        for (const name of ['NO_DATA', 'known', 'countText', 'pctOf', 'pctText', 'knownOr']) {
            assert.doesNotMatch(source, new RegExp(`^const ${name}\\s*=`, 'm'), `${page}: no local ${name}`);
        }
        assert.match(source, /\bknown\b[^;]*\} from '\.\/components\/CrmShared\.jsx'/s, `${page}: imports the shared helpers`);
    }
});
