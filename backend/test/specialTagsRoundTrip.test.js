/* Special tags: "Download current" → Upload CSV must be a lossless round trip.
 *
 * The page writes the file with specialTagReportCsv (web/src/pages/targets/
 * rsoIncentiveModel.js, a pure module imported here by relative path) and
 * downloadCsv prepends a UTF-8 BOM. The server reads it back with
 * parseSpecialTags (backend/src/services/targets.service.js). Both halves have
 * to agree about three things a spreadsheet loves to break: the '# key,value'
 * report block above the table, a tag ID such as 00099 that must stay text, and
 * the Type column, which the file writes as % or ₹ and the parser reads back as
 * pct or flat.
 *
 * No database: both modules are imported for their pure functions only.
 *   npm test -- specialTagsRoundTrip
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { specialTagReportCsv } from '../../web/src/pages/targets/rsoIncentiveModel.js';
import { parseSpecialTags } from '../src/services/targets.service.js';

const ROWS = [
    { main_category: 'pjws', tag_id: '00099', rate: 7, rate_type: 'pct' },
    { main_category: 'diamond-jewellery', tag_id: '0012345', rate: 5000, rate_type: 'flat' },
    { main_category: 'gold-plain', tag_id: 'AB-001', rate: 1.5, rate_type: 'pct' },
];

const META = {
    report: 'RSO incentive special tags',
    scope: 'All showrooms',
    filters: { Month: '2026-09' },
    dateBasis: 'Bill date',
    generatedAt: new Date('2026-09-20T06:30:00.000Z'),
};

/** Exactly what the browser downloads: the report CSV behind a UTF-8 BOM. */
const downloadedBytes = (rows, meta) => Buffer.from('﻿' + specialTagReportCsv(rows, meta), 'utf8');

test('the downloaded special-tag file parses back to the same rows', () => {
    const csv = specialTagReportCsv(ROWS, META);
    assert.match(csv, /^# Report,RSO incentive special tags/, 'the report block comes first');
    assert.match(csv, /\n# Rows,3\n/, 'the report block counts the table rows');
    assert.match(csv, /"=""00099"""/, 'the tag ID is written as a text literal so 00099 keeps its zeros');

    assert.deepEqual(parseSpecialTags(downloadedBytes(ROWS, META)), ROWS);
});

test('the BOM and the report block do not shift the table header', () => {
    // Without meta the file still opens with a report block (Report/Timezone/
    // Generated at/Coverage/Rows), so the parser must find the header by name.
    assert.deepEqual(parseSpecialTags(downloadedBytes(ROWS, {})), ROWS);

    // downloadCsv's BOM is load-bearing, not decoration: the Type column writes
    // ₹ for a flat rate, and only a UTF-8 declaration keeps that character
    // readable, so the flat row must still come back as flat.
    const withBom = downloadedBytes(ROWS, META);
    assert.deepEqual([...withBom.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'the download starts with a UTF-8 BOM');
    assert.equal(parseSpecialTags(withBom).find((row) => row.tag_id === '0012345').rate_type, 'flat');
});

test('an empty special-tag table round-trips to no rows, never to a phantom row', () => {
    assert.deepEqual(parseSpecialTags(downloadedBytes([], META)), []);
});
