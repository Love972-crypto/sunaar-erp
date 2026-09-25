/* W10-05 design decisions (landed from the W10-05 verification, U228).
 * 1. Captions decode: a track only for a valid media-endpoint URL on the ticket.
 * 2. Static: the decided category icon set, no gem/sparkle/ring icons,
 *    no hex colours in the owned JSX, age + category tokens defined for
 *    light and dark and consumed through classes.
 * Repo-relative: run with  node --test web/test/w10-05-design-decisions.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { decodeTrainingViewerCaptions, decodeTrainingViewerTicket } from '../src/pages/training/trainingViewerModel.js';

/* Paths are relative to web/, e.g. 'src/components/Sidebar.jsx'. */
const read = (file) => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');

const DOC = '/api/training/resources/12/document';
const PAGE = 'https://erp.test/training/12';

test('captions: a valid ticket caption URL becomes a default English track', () => {
    const ticket = { url: '/api/training/media/v', expiresAt: new Date(Date.now() + 60000).toISOString(),
        captions: { url: '/api/training/media/caption-token' } };
    assert.deepEqual(decodeTrainingViewerCaptions(ticket, DOC, PAGE), {
        url: 'https://erp.test/api/training/media/caption-token', srclang: 'en', label: 'English', crossOrigin: false,
    });
    assert.equal(decodeTrainingViewerTicket(ticket, DOC, PAGE), '/api/training/media/v', 'video decode unchanged by captions');
});

test('captions: bare captionsUrl, explicit language/label and a cross-origin API', () => {
    assert.equal(decodeTrainingViewerCaptions({ captionsUrl: '/api/training/media/c' }, DOC, PAGE).url,
        'https://erp.test/api/training/media/c');
    const hi = decodeTrainingViewerCaptions({ captions: { url: '/api/training/media/c', srclang: 'hi', label: ' Hindi ' } }, DOC, PAGE);
    assert.equal(hi.srclang, 'hi');
    assert.equal(hi.label, 'Hindi');
    const api = 'https://api.erp.test/api/training/resources/12/document';
    const cross = decodeTrainingViewerCaptions({ captions: { url: '/api/training/media/c' } }, api, PAGE);
    assert.equal(cross.url, 'https://api.erp.test/api/training/media/c', 'root-relative resolves against the API origin');
    assert.equal(cross.crossOrigin, true, 'cross-origin tracks ask the video for CORS');
    const odd = decodeTrainingViewerCaptions({ captions: { url: '/api/training/media/c', srclang: 'EN_us', label: 'x'.repeat(61) } }, DOC, PAGE);
    assert.equal(odd.srclang, 'en');
    assert.equal(odd.label, 'English');
});

test('captions: absent, malformed or foreign caption URLs give no track and never throw', () => {
    const tickets = [null, undefined, {}, { captions: null }, { captions: [] }, { captions: {} }, { captions: { url: '' } },
        { captions: { url: 42 } }, { captionsUrl: 7 },
        { captions: { url: 'https://foreign.test/api/training/media/c' } },
        { captions: { url: 'javascript:alert(1)' } },
        { captions: { url: '/api/training/media/' } },
        { captions: { url: '/api/training/media/c?x=1' } },
        { captions: { url: '/api/training/media/c#t' } },
        { captions: { url: '/api/training/media/c/more' } },
        { captions: { url: '//foreign.test/api/training/media/c' } },
        { captions: { url: '/api/training/resources/12/document' } }];
    for (const ticket of tickets) {
        assert.equal(decodeTrainingViewerCaptions(ticket, DOC, PAGE), null, JSON.stringify(ticket));
    }
});

test('static: the decided category nav icon set, and no gem/sparkle/ring icons', async () => {
    const sidebar = await read('src/components/Sidebar.jsx');
    const map = sidebar.match(/const CATEGORY_NAV_ICONS = Object\.freeze\(\{([\s\S]*?)\}\);/);
    assert.ok(map, 'CATEGORY_NAV_ICONS is defined');
    const entries = Object.fromEntries([...map[1].matchAll(/(\w+):\s*(Icon\w+)/g)].map((m) => [m[1], m[2]]));
    assert.deepEqual(entries, { goldPlain: 'IconCircle', diamond: 'IconLayers', pjws: 'IconTags', others: 'IconArchive' });
    for (const key of ['goldPlain', 'diamond', 'pjws', 'others']) {
        assert.equal(sidebar.split(`CATEGORY_NAV_ICONS.${key}`).length - 1, 3, `${key}: Stock NAV + Sales NAV + INVENTORY_NAV use the map`);
    }
    for (const file of ['src/components/Sidebar.jsx', 'src/pages/sales/VendorTurnDashboard.jsx']) {
        assert.doesNotMatch(await read(file), /\bIcon(Gem|Sparkle|Ring)\b/, `${file}: no gem, sparkle or ring icon`);
    }
});

test('static: no hex colour in the owned JSX; the token scales the pages read are defined', async () => {
    for (const file of ['src/pages/sales/VendorTurnDashboard.jsx', 'src/components/Sidebar.jsx', 'src/pages/Dashboard.jsx',
        'src/pages/training/TrainingViewer.jsx', 'src/anvatrix/Chrome.jsx']) {
        assert.doesNotMatch(await read(file), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, `${file}: no hex/rgb colour`);
    }
    /* Ported: theme.css was deleted; its successor is the Anvatrix token file.
       --space-2-5 is 10px there, the same geometry as the old 0.625rem at the
       16px root. The caps ladder is complete again (03…22; the wide 14/18/22
       steps were restored in this pass). OBSOLETE here: --glass-border-hi —
       the token was deleted and nothing reads it any more (.vp-card:hover
       now uses --border-strong, pinned by design-r1-g5 D-tokens-7), so it
       cannot be emerald. */
    const theme = await read('src/anvatrix/design/tokens.css');
    assert.doesNotMatch(theme, /--glass-border-hi:[^;]*primary/, '--glass-border-hi is never emerald');
    assert.match(theme, /--space-2-5:\s*(?:0\.625rem|10px);/);
    assert.match(theme, /--font-mono:\s*var\(--font-sans\);/);
    assert.match(theme, /--font-weight-light:\s*300;/);
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the caps ladder carries the wide 14 / 18 / 22 steps too" (a type-scale
       look, restored into the token file by a repair that was undone) — the
       owner's own token file stops the ladder at 10, and nothing in src/
       reads 14, 18 or 22. The non-look half is kept and widened: every caps
       step any stylesheet or page reads is defined. */
    for (const step of ['03', '04', '05', '06', '08', '09', '10']) assert.match(theme, new RegExp(`--letter-spacing-caps-${step}:`));
    const walk = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).reduce(async (acc, entry) => {
        const list = await acc;
        const target = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
        if (entry.isDirectory()) return [...list, ...await walk(target)];
        return /\.(css|jsx?)$/.test(entry.name) ? [...list, target] : list;
    }, Promise.resolve([]));
    const readSteps = new Set();
    for (const file of await walk(new URL('../src/', import.meta.url))) {
        for (const match of (await fs.readFile(file, 'utf8')).matchAll(/var\(--letter-spacing-caps-(\d+)\)/g)) readSteps.add(match[1]);
    }
    assert.ok(readSteps.size > 0, 'the sweep found caps steps in use');
    for (const step of readSteps) assert.match(theme, new RegExp(`--letter-spacing-caps-${step}:`), `caps step ${step} is read, so it is defined`);
    const vt = await read('src/anvatrix/vendor-turn-bridge.css');
    assert.doesNotMatch(vt, /\.vtx \.sov-card__toggle/, 'page-scoped toggle override removed');
    const ledgerPage = await read('src/pages/stock/DailyLedgerDashboard.jsx');
    assert.match(ledgerPage, /from '..\/..\/anvatrix\//, 'daily ledger is on Anvatrix');
    assert.doesNotMatch(ledgerPage, /daily-ledger\.css/, 'daily-ledger.css retired');
});

test('static: category and age colour are the owner’s tokens, in both themes, read through them', async () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "category and age colours are the Pearl --color-category-* /
       --color-age-* tokens; vendor-turn aliases them and the daily ledger
       paints categories through them" (OQ-18 / W10-05) — the owner's own
       design colours categories with its chart hues (gold --chart-4, diamond
       --chart-3, PJWS --chart-2, Others --chart-5) and the age ramp with its
       state tokens (--vtx-age-* → --success / --warning / --accent / --danger
       / --ink-muted); its daily ledger names categories in words and paints
       no category colour, so that assertion is removed. Still binding: every
       one of these colours is a token defined for light AND dark, read
       through a variable, never a literal. */
    const theme = (await read('src/anvatrix/design/tokens.css')).replace(/\r\n/g, '\n');
    const [light, dark] = theme.split(/\[data-theme="dark"\]/);
    const CATEGORY = { 'gold-plain': '--chart-4', 'diamond-jewellery': '--chart-3', pjws: '--chart-2', others: '--chart-5' };
    const AGE = { normal: '--success', monitor: '--warning', push: '--accent', clearance: '--danger', dead: '--ink-muted' };
    for (const block of [light, dark]) {
        for (const token of [...Object.values(CATEGORY), ...Object.values(AGE)]) {
            assert.match(block, new RegExp(`${token}:\\s*#[0-9a-f]{6,8};`), `${token} is defined in this theme`);
        }
    }
    const vt = await read('src/anvatrix/vendor-turn-bridge.css');
    for (const [bucket, token] of Object.entries(AGE)) assert.match(vt, new RegExp(`--vtx-age-${bucket}: var\\(${token}\\);`));
    for (const [slug, token] of Object.entries(CATEGORY)) assert.match(vt, new RegExp(`\\.vtx-catdot--${slug}\\s*\\{ background: var\\(${token}\\); \\}`));
    const cadence = await read('src/components/sales/SalesCadenceParts.jsx');
    for (const [slug, token] of Object.entries(CATEGORY)) assert.match(cadence, new RegExp(`'${slug}':[^\\n]*color: 'var\\(${token}\\)'`));
});

test('static: boot splash is typographic only; CRM tile wording; captions track wiring', async () => {
    /* Ported: BrandLoader is gone; the two Anvatrix loaders are Splash (cold
       open) and BootSplash (auth races). OQ-18 "remove the Anvatrix logo from
       the loader" is checked on BOTH loader bodies — not on the whole of
       Chrome.jsx, which also holds the sign-in lockup (a separate screen). */
    const chrome = await read('src/anvatrix/Chrome.jsx');
    const body = (name) => {
        const start = chrome.indexOf(`export function ${name}(`);
        assert.ok(start >= 0, `${name} exists`);
        const next = chrome.indexOf('\nexport function ', start + 1);
        return chrome.slice(start, next < 0 ? undefined : next);
    };
    for (const name of ['Splash', 'BootSplash']) {
        const splash = body(name);
        assert.match(splash, /Sunaar The Jeweller/, `${name} names the product in words`);
        assert.doesNotMatch(splash, /brand-loader__ring|<img|<svg|\.svg|\.png|\.webp|appIconUrl|Anvatrix/i, `${name}: no ring or logo asset`);
    }
    const dash = await read('src/pages/Dashboard.jsx');
    /* The CRM quick-access tile that carried this wording was removed with the
       whole 9-tile grid on the owner's 20-Sep answer
       (OWNER_DECISIONS_2026-09-14.md:169). The rule it pinned — the legacy CRM
       figures count customer-ID creation, never walk-ins (OQ-03, CRM-12) — is
       still stated on this page, in the Business Insights footnote, so the
       assertion is re-aimed there rather than dropped. */
    /* Ported: the Anvatrix dashboard states the rule on the Customer ID
       conversion Stat itself (label + caption) instead of in a footnote. */
    /* 25-Sep-2026: on a phone the label shows a shorter form; the full
       label is the first argument of phoneLabel (PhoneLabel.jsx). */
    assert.match(dash, /label=(?:"Customer ID conversion"|\{phoneLabel\('Customer ID conversion',)/);
    /* Restored 25-Sep-2026 (HOME-33): the caption now carries the counts
       ("Customer IDs registered 3 · Converted 2 · never walk-ins"); its words
       live in the page's model, homeDashboardModel.js. */
    const model = await read('src/pages/homeDashboardModel.js');
    assert.match(dash, /caption=\{conversionMissing \? CONVERSION_DEFINITION : conversionCounts\(conversion\)\}/);
    assert.match(model, /CONVERSION_DEFINITION = 'Customer IDs registered in the period · never walk-ins'/,
        'the figure says it counts customer-ID registrations and never walk-ins');
    assert.match(model, /'never walk-ins',\s*\]\.join\(' · '\)/, 'and so does the caption with counts');
    assert.doesNotMatch(dash, /'Walk-ins, conversion, returns'/);
    assert.doesNotMatch(dash, /BrandLoader/, 'no single page-wide loader on the dashboard');
    const viewer = await read('src/pages/training/TrainingViewer.jsx');
    assert.match(viewer, /<track\s+kind="captions"/);
    assert.match(viewer, /Captions are not available for this video\./);
});

test('static: the dashboard says walk-in conversion is still to come (OQ-13)', async () => {
    /* STILL FAILING ON PURPOSE (fix pass A7, 24-Sep-2026) — NOT a look rule,
       so OWNER_DECISIONS batch 18 does not supersede it. Rule: OQ-13 (second
       batch) "walk-in conversion is visible to admin and above"; until
       reception visits are imported, the dashboard says so in words, so an
       absent figure is stated rather than silently missing. File:
       web/src/pages/Dashboard.jsx — the owner's design has no walk-in
       conversion figure and no such sentence (only the Customer ID
       conversion Stat, captioned "never walk-ins"). The fix-pass A4 restore
       of the sentence was undone with the other web/src edits, and web/src
       is not to be touched. For the owner: restore the sentence, or record
       that OQ-13's walk-in line is withdrawn.
       RESTORED 25-Sep-2026 (owner: everything the Cursor UI dropped comes
       back, HOME-34): the Business insights footnote says it again. Its words
       live in the page's model; the page renders that footnote. */
    const dash = await read('src/pages/Dashboard.jsx');
    const model = await read('src/pages/homeDashboardModel.js');
    assert.match(dash, /insightsFootnote\(\{/, 'Home renders the insights footnote');
    assert.match(model, /Walk-in conversion from reception visits will appear alongside once visits are imported/);
});
