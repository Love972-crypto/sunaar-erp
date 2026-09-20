/* Design cleanup DESIGN-R1-G4 — D-Calling-workspace-mobile-11 (CRM date format).
 *
 * customerDate() is the one date helper every CRM screen shares (Customer
 * Follow-ups, Customer 360 timestamps, Customer directory, Customer purchase
 * MIS). The approved canvas writes "13-Sep-2026" and "14-Sep-2026 · 14:22";
 * en-IN Intl wrote "13 Sept 2026" and "19 Sept 2026, 17:05". These checks pin:
 *   - DD-Mon-YYYY, the month always a three-letter English abbreviation
 *     (Sep, never Sept), the same spelling as the app's prettyDate;
 *   - "DD-Mon-YYYY · HH:mm" with includeTime, in India time, 24-hour, midnight
 *     as 00:xx; callers add " IST";
 *   - the IST calendar day, whatever the browser's own time zone;
 *   - a missing or unreadable value stays "—".
 *
 *   node --test web/test/design-r1-g4-customer-date.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { customerDate } from '../src/pages/crm/components/customerDisplay.js';
import { prettyDate } from '../src/utils/numberFormat.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const displayUrl = pathToFileURL(path.join(here, '../src/pages/crm/components/customerDisplay.js')).href;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

test('canvas copy: DD-Mon-YYYY, and DD-Mon-YYYY · HH:mm with a time, in India time', () => {
    /* 13-Sep-2026 08:52 UTC is 14:22 IST on the same day. */
    assert.equal(customerDate('2026-09-13T08:52:00Z'), '13-Sep-2026');
    assert.equal(customerDate('2026-09-14T08:52:00Z', true), '14-Sep-2026 · 14:22');
    /* The history line "28-Apr-2026 · Amit K." starts with the plain date. */
    assert.equal(customerDate('2026-04-28T06:30:00Z'), '28-Apr-2026');
    assert.equal(customerDate('2026-04-28T06:30:00Z', true), '28-Apr-2026 · 12:00');
    /* Callers append " IST"; the whole stamp keeps one shape. */
    assert.match(`${customerDate('2026-09-19T11:35:00Z', true)} IST`, /^19-Sep-2026 · 17:05 IST$/);
});

test('September is Sep, never Sept, and every month is a three-letter English abbreviation', () => {
    for (let month = 1; month <= 12; month += 1) {
        const iso = `2026-${String(month).padStart(2, '0')}-15T06:30:00Z`;
        const expected = `15-${MONTHS[month - 1]}-2026`;
        assert.equal(customerDate(iso), expected, `month ${month}`);
        assert.equal(customerDate(iso, true), `${expected} · 12:00`, `month ${month} with time`);
        /* Same spelling as the shared prettyDate helper used across the app. */
        assert.equal(customerDate(iso), prettyDate(iso.slice(0, 10)), `month ${month} matches prettyDate`);
        assert.match(customerDate(iso, true), /^\d{2}-[A-Z][a-z]{2}-\d{4} · \d{2}:\d{2}$/);
    }
    assert.doesNotMatch(customerDate('2026-09-01T00:00:00Z', true), /Sept/);
});

test('the IST calendar day and a 24-hour clock with midnight as 00', () => {
    /* 18:30 UTC is exactly midnight IST on the next day. */
    assert.equal(customerDate('2026-09-13T18:30:00Z', true), '14-Sep-2026 · 00:00');
    assert.equal(customerDate('2026-09-13T19:05:00Z', true), '14-Sep-2026 · 00:35');
    assert.equal(customerDate('2026-09-13T18:29:00Z', true), '13-Sep-2026 · 23:59');
    assert.equal(customerDate('2026-09-13T18:29:00Z'), '13-Sep-2026');
    /* Year end rolls in IST, not UTC. */
    assert.equal(customerDate('2026-12-31T18:45:00Z', true), '01-Jan-2027 · 00:15');
    /* Afternoon hours are 24-hour, with no am/pm. */
    assert.equal(customerDate('2026-09-14T11:40:00Z', true), '14-Sep-2026 · 17:10');
});

test('date-only values keep their calendar day', () => {
    assert.equal(customerDate('2026-09-13'), '13-Sep-2026');
    /* CustomerFollowUps.calendarLabel passes a DATE as IST midnight. */
    assert.equal(customerDate('2026-09-13T00:00:00+05:30'), '13-Sep-2026');
    assert.equal(customerDate('2099-12-12'), '12-Dec-2099');
    assert.equal(customerDate('2026-02-01'), '01-Feb-2026');
});

test('Date objects and epoch milliseconds format the same way', () => {
    const at = Date.UTC(2026, 8, 14, 8, 52);
    assert.equal(customerDate(new Date(at), true), '14-Sep-2026 · 14:22');
    assert.equal(customerDate(at, true), '14-Sep-2026 · 14:22');
});

test('missing or unreadable values stay "—", never a made-up date', () => {
    for (const value of [null, undefined, '', 'not a date', '2026-13-45', Number.NaN]) {
        assert.equal(customerDate(value), '—', `plain ${String(value)}`);
        assert.equal(customerDate(value, true), '—', `with time ${String(value)}`);
    }
});

test('the output does not depend on the browser time zone', () => {
    const script = `const { customerDate } = await import(${JSON.stringify(displayUrl)});
process.stdout.write(JSON.stringify([
    customerDate('2026-09-13T18:30:00Z', true),
    customerDate('2026-09-13T08:52:00Z'),
    customerDate('2026-09-13'),
    customerDate('2026-09-13T00:00:00+05:30'),
]));`;
    for (const tz of ['Pacific/Auckland', 'America/Los_Angeles', 'UTC']) {
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
            env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TZ: tz },
            encoding: 'utf8',
        });
        assert.equal(run.status, 0, `${tz}: ${run.stderr}`);
        assert.deepEqual(JSON.parse(run.stdout), ['14-Sep-2026 · 00:00', '13-Sep-2026', '13-Sep-2026', '13-Sep-2026'], tz);
    }
});
