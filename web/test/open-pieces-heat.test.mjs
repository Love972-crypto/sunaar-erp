/* Order Exceptions, "Open pieces by vendor and age" (VOX-01 / VOX-03,
   restored 25-Sep-2026 on the owner's "sab wapas lao, naye design me"):
   one shading scale for every vendor, the oldest aged pieces as the closed
   card's badge, and the "Stronger shading means more pieces." key (never
   "darker": on the dark theme the top step is the brightest). The rendered
   twin is web/test/order-exceptions.browser.mjs (data-heat steps, contrast). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HEAT_STEPS, agedPiecesBadge, heatLevel, heatScaleMax } from '../src/pages/vendors/openPiecesHeat.js';

const WEB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const page = fs.readFileSync(path.join(WEB, 'src/pages/vendors/VendorOrderExceptions.jsx'), 'utf8');
const DAY_KEYS = ['0-7', '8-15', '16-30', '31+'];
const group = (pcs) => ({ buckets: Object.fromEntries([...DAY_KEYS, 'undated'].map((key, index) => [key, pcs[index] == null ? null : { pcs: pcs[index] }])) });

test('the scale is the largest day-bucket cell across every vendor; undated and unrecorded cells never set it', () => {
    const groups = [group([42, 31, 4, 8, 900]), group([38, 12, 0, 0, 0]), group([9, 6, 6, 8, 5])];
    assert.equal(heatScaleMax(groups, DAY_KEYS), 42, 'the undated 900 is not a day bucket');
    assert.equal(heatScaleMax([group([null, null, null, null, null])], DAY_KEYS), 0);
    assert.equal(heatScaleMax([], DAY_KEYS), 0);
    assert.equal(heatScaleMax(undefined, DAY_KEYS), 0);
});

test('levels: the largest cell is the strongest step, a zero or unknown cell is unshaded', () => {
    assert.equal(HEAT_STEPS, 4);
    assert.equal(heatLevel(42, 42), 4);
    assert.equal(heatLevel(31, 42), 3);
    assert.equal(heatLevel(12, 42), 2);
    assert.equal(heatLevel(4, 42), 1, 'a small count still shows the lightest shade');
    assert.equal(heatLevel(0, 42), 0, 'a real zero is printed but not shaded');
    assert.equal(heatLevel(null, 42), 0, 'Not recorded is never shaded as if it were a count');
    assert.equal(heatLevel(undefined, 42), 0);
    assert.equal(heatLevel(5, 0), 0, 'no scale, no shading');
});

test('the closed card flags its oldest aged pieces: over 30 days danger, 16–30 warning, nothing younger', () => {
    assert.deepEqual(agedPiecesBadge(group([42, 31, 4, 8, 0]).buckets), { label: '8 pcs over 30 days', tone: 'danger' });
    assert.deepEqual(agedPiecesBadge(group([1, 0, 6, 0, 0]).buckets), { label: '6 pcs at 16–30 days', tone: 'warning' });
    assert.equal(agedPiecesBadge(group([38, 12, 0, 0, 0]).buckets), null);
    assert.equal(agedPiecesBadge(group([1, 1, null, null, 0]).buckets), null, 'an unrecorded bucket is not flagged');
    assert.deepEqual(agedPiecesBadge(group([0, 0, 0, 1200, 0]).buckets), { label: '1,200 pcs over 30 days', tone: 'danger' });
    assert.equal(agedPiecesBadge(undefined), null);
});

test('the page shades every day-bucket fact on that one scale, badges each card and keeps the key', () => {
    assert.match(page, /const max = useMemo\(\(\) => heatScaleMax\(groups, OPEN_BUCKETS\.map\(\(bucket\) => bucket\.key\)\), \[groups\]\);/,
        'the scale comes from every vendor, not the page on screen');
    assert.match(page, /<span style=\{style\} data-heat=\{level\} data-bucket=\{key\}>\{pcsCell\(cell\)\}<\/span>/);
    assert.match(page, /v: heat\(row\.buckets\?\.\[bucket\.key\], bucket\.key\)/);
    assert.match(page, /badge: agedPiecesBadge\(row\.buckets\) \|\| undefined/);
    assert.match(page, /Stronger shading means more pieces\. Age is counted in days/);
    assert.doesNotMatch(page, /Darker cells/, 'the top step is the brightest on the dark theme, so the key cannot say darker');
    assert.doesNotMatch(page, /const heat = \(cell\) => pcsCell\(cell\);/, 'the unshaded stand-in is gone');
    /* VOX-03: the totals card says it is every vendor, not one more vendor on page 2. */
    assert.match(page, /meta: `Every vendor in these filters · \$\{pcsCell\(totals\.total\)\} pcs/);
});
