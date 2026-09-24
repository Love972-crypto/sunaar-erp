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

test('static: no hex colour in the owned JSX; category and age colour via classes and tokens', async () => {
    for (const file of ['src/pages/sales/VendorTurnDashboard.jsx', 'src/components/Sidebar.jsx', 'src/pages/Dashboard.jsx',
        'src/pages/training/TrainingViewer.jsx', 'src/anvatrix/Chrome.jsx']) {
        assert.doesNotMatch(await read(file), /#[0-9a-fA-F]{3,8}\b|rgba?\(/, `${file}: no hex/rgb colour`);
    }
    const theme = await read('src/styles/theme.css');
    const [light, dark] = theme.split(/\[data-theme="dark"\]/);
    for (const block of [light, dark]) {
        for (const token of ['gold', 'diamond', 'pjws', 'others']) assert.match(block, new RegExp(`--color-category-${token}:\\s*#[0-9a-f]{6};`));
        for (const token of ['normal', 'monitor', 'push', 'clearance', 'dead']) assert.match(block, new RegExp(`--color-age-${token}:\\s*#[0-9a-f]{6};`));
    }
    assert.doesNotMatch(light.split('--glass-border-hi:')[1].split(';')[0], /primary/, '--glass-border-hi is no longer emerald');
    assert.doesNotMatch(dark.split('--glass-border-hi:')[1].split(';')[0], /primary/, 'dark --glass-border-hi is no longer emerald');
    assert.match(theme, /--space-2-5:\s*0\.625rem;/);
    assert.match(theme, /--font-mono:\s*var\(--font-sans\);/);
    assert.match(theme, /--font-weight-light:\s*300;/);
    for (const step of ['03', '04', '05', '06', '08', '09', '10', '14', '18', '22']) assert.match(theme, new RegExp(`--letter-spacing-caps-${step}:`));
    const vt = await read('src/styles/vendor-turn.css');
    for (const token of ['normal', 'monitor', 'push', 'clearance', 'dead']) assert.match(vt, new RegExp(`--vtx-age-${token}: var\\(--color-age-${token}\\);`));
    assert.doesNotMatch(vt, /\.vtx \.sov-card__toggle/, 'page-scoped toggle override removed');
    const ledgerPage = await read('src/pages/stock/DailyLedgerDashboard.jsx');
    assert.match(ledgerPage, /from '..\/..\/anvatrix\//, 'daily ledger is on Anvatrix');
    assert.doesNotMatch(ledgerPage, /daily-ledger\.css/, 'daily-ledger.css retired');
});

test('static: boot splash is typographic only; CRM tile wording; captions track wiring', async () => {
    const splash = await read('src/anvatrix/Chrome.jsx');
    assert.match(splash, /export function BootSplash/);
    assert.match(splash, /Sunaar The Jeweller/);
    assert.doesNotMatch(splash, /brand-loader__ring|<img|\.svg|\.png/i, 'no ring or logo asset in BootSplash');
    const dash = await read('src/pages/Dashboard.jsx');
    /* The CRM quick-access tile that carried this wording was removed with the
       whole 9-tile grid on the owner's 20-Sep answer
       (OWNER_DECISIONS_2026-09-14.md:169). The rule it pinned — the legacy CRM
       figures count customer-ID creation, never walk-ins (OQ-03, CRM-12) — is
       still stated on this page, in the Business Insights footnote, so the
       assertion is re-aimed there rather than dropped. */
    assert.match(dash, /Customer ID conversion counts customer IDs registered in the period/);
    assert.match(dash, /Walk-in conversion from reception visits will appear alongside once visits are imported/);
    assert.doesNotMatch(dash, /'Walk-ins, conversion, returns'/);
    assert.doesNotMatch(dash, /BrandLoader/, 'no single page-wide loader on the dashboard');
    const viewer = await read('src/pages/training/TrainingViewer.jsx');
    assert.match(viewer, /<track\s+kind="captions"/);
    assert.match(viewer, /Captions are not available for this video\./);
});
