/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): the ONE
 * "is this mobile reachable?" rule, proved on a real PostgreSQL server.
 *
 * backend/src/services/mobileIdentity.service.js owns the rule in JavaScript.
 * db/migrations/2026_09_26_shared_mobile_rule.sql is its SQL form
 * (crm.junk_mobile / crm.linkable_mobile), which
 * customer_reference.ingest_referral() calls instead of writing the rule out
 * a second time. This suite EXECUTES both and compares them, so the two
 * cannot drift: a pattern added in the module and not regenerated into the
 * migration fails here.
 *
 * It then drives ingest_referral() itself, because a referral is a lead
 * somebody will CALL - the one place in this repository where "reachable" has
 * a consequence a customer feels.
 *
 * crm.valid_mobile() (crm-schema.sql) is the SEPARATE Data Fill Rate scoring
 * rule and is applied here from that very file, not copied: the referral
 * register applies both, and this suite proves they stay distinct - a number
 * this rule refuses (9922000000) is still reachable.
 *
 * PostgreSQL part: set MOBILE_RULE_TEST_URL to a NEWLY CREATED EMPTY loopback
 * database named sunaar_mobile_rule_test_<suffix>. The shared guard
 * (helpers/disposableDatabase.js) refuses anything else and skips when the
 * database is missing or not empty. Drop it afterwards.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import {
    isJunkMobile, linkableMobile, MOBILE_JUNK_NUMBERS, normaliseMobile,
} from '../src/services/mobileIdentity.service.js';

const disposable = await requireDisposableUrl('MOBILE_RULE_TEST_URL', /^sunaar_mobile_rule_test_[a-z0-9_]+$/);
after(() => disposable.close());

const DB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db');
const MOBILE_RULE_FILE = path.join(DB_DIR, 'migrations', '2026_09_26_shared_mobile_rule.sql');
const CRM_SCHEMA_FILE = path.join(DB_DIR, 'crm-schema.sql');
const REFERENCE_SCHEMA_FILE = path.join(DB_DIR, 'customer-reference-schema.sql');

/* crm.valid_mobile() is taken from the REAL crm-schema.sql rather than
   written into this fixture: applying the whole file would pull in the entire
   CRM master, and a hand-copied function would prove nothing. */
const validMobileDdl = async () => {
    const schema = await fs.readFile(CRM_SCHEMA_FILE, 'utf8');
    const start = schema.indexOf('CREATE OR REPLACE FUNCTION crm.valid_mobile(p TEXT)');
    assert.ok(start >= 0, 'crm.valid_mobile is still defined in crm-schema.sql');
    const end = schema.indexOf('$fn$;', start);
    assert.ok(end > start, 'crm.valid_mobile has a closing $fn$;');
    return schema.slice(start, end + '$fn$;'.length);
};

const FIXTURE_SQL = `
CREATE SCHEMA core;
CREATE SCHEMA hr;
CREATE TABLE core.branches (
    id         SERIAL PRIMARY KEY,
    code       VARCHAR(20)  UNIQUE NOT NULL,
    name       VARCHAR(120) NOT NULL,
    city       VARCHAR(80),
    is_active  BOOLEAN      NOT NULL DEFAULT TRUE,
    location   VARCHAR(200),
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    sells      BOOLEAN      NOT NULL DEFAULT TRUE
);
CREATE TABLE hr.employees (
    id            SERIAL PRIMARY KEY,
    emp_code      VARCHAR(40)  UNIQUE NOT NULL,
    full_name     VARCHAR(120) NOT NULL,
    email         VARCHAR(180) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL,
    branch_id     INTEGER      NOT NULL REFERENCES core.branches(id),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE
);
INSERT INTO core.branches (id, code, name, is_active) VALUES (1, 'MRU1', 'Synthetic Rule Showroom', TRUE);
INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
    ('7101', 'Synthetic RSO', 'rso.rule@example.invalid', 'x', 'user', 1);
`;

/* Every value the rule must answer for: the owner's junk forms, the shapes a
   staff member really types, and ordinary reachable numbers. */
const CASES = [
    ...MOBILE_JUNK_NUMBERS,
    '9999999999', '0000000000', '1234567890', '0123456789', '9876543210',
    '+91 99999 99999', '+91-12345-67890', '919876543210', '09876543210',
    '', '   ', '98123', '981234567', 'abcdefghij', 'na',
    '5812345678', '0812345678', '1812345678',
    '9812345678', '+919812345678', '+91 98123 45678', '98-123-456-78',
    '09812345678', '00919812345678', '9922000000', '9182888888',
    '6012345987', '7042318899', '8912604571', '9000000001',
];

const ingest = async (db, mobile) => (await db.query(
    `SELECT customer_reference.ingest_referral('MRU1', '2026-09-13', '7101', 'Form Name',
            'Synthetic Referrer', 'Synthetic Customer', $1, 'n8n') AS receipt`,
    [mobile],
)).rows[0].receipt;

test('the SQL rule and the JavaScript rule answer identically for every case', { skip: disposable.skip }, async () => {
    const db = disposable.pool;
    const migration = await fs.readFile(MOBILE_RULE_FILE, 'utf8');
    await db.query(migration);
    await db.query(migration); // idempotent: CREATE SCHEMA IF NOT EXISTS + CREATE OR REPLACE

    const { rows } = await db.query(
        `SELECT v AS value, crm.linkable_mobile(v) AS linkable, crm.junk_mobile(v) AS junk
           FROM unnest($1::text[]) AS v`,
        [CASES],
    );
    assert.equal(rows.length, CASES.length);
    for (const row of rows) {
        const expected = linkableMobile(row.value) !== null;
        assert.equal(row.linkable, expected,
            `crm.linkable_mobile(${JSON.stringify(row.value)}) = ${row.linkable}, the module says ${expected}`);
        /* crm.junk_mobile only judges a number that HAS ten digits to judge;
           the module's isJunkMobile also calls anything shorter junk, because
           there is nothing to link on. Compare them where both speak. */
        const normalised = normaliseMobile(row.value);
        const expectedJunk = normalised !== null && isJunkMobile(normalised);
        assert.equal(row.junk, expectedJunk,
            `crm.junk_mobile(${JSON.stringify(row.value)}) = ${row.junk}, the module says ${expectedJunk}`);
    }

    /* And every generated literal really is refused by the database. */
    const { rows: junkRows } = await db.query(
        'SELECT COUNT(*) FILTER (WHERE crm.linkable_mobile(v))::int AS linkable FROM unnest($1::text[]) AS v',
        [[...MOBILE_JUNK_NUMBERS]],
    );
    assert.equal(junkRows[0].linkable, 0, 'not one generated junk literal is linkable in the database');
});

test('a referral asks that one rule: a placeholder and a straight run are refused, a +91 number is one lead',
    { skip: disposable.skip }, async () => {
        const db = disposable.pool;
        await db.query(FIXTURE_SQL);
        await db.query(await validMobileDdl());
        const ddl = await fs.readFile(REFERENCE_SCHEMA_FILE, 'utf8');
        await db.query(ddl);

        /* A real number is accepted and stored as its 10 digits. */
        const ok = await ingest(db, '9812345678');
        assert.equal(ok.ok, true);
        assert.equal(ok.action, 'inserted');
        assert.equal((await db.query('SELECT referred_mobile FROM customer_reference.referrals ORDER BY id')).rows[0].referred_mobile,
            '9812345678');

        /* THE OWNER'S JUNK FORMS. 9999999999 is the staff placeholder; a
           straight run was ACCEPTED as a lead before this change. */
        assert.deepEqual(await ingest(db, '9999999999'), { ok: false, error: 'placeholder_mobile', value: '9999999999' });
        assert.deepEqual(await ingest(db, '0000000000'), { ok: false, error: 'placeholder_mobile', value: '0000000000' });
        assert.deepEqual(await ingest(db, '1234567890'), { ok: false, error: 'placeholder_mobile', value: '1234567890' });
        assert.deepEqual(await ingest(db, '9876543210'), { ok: false, error: 'placeholder_mobile', value: '9876543210' });

        /* Bad format keeps its own answer: shorter than 10, blank, not 6-9. */
        for (const value of ['98123', '981234567', '', '   ', '5812345678']) {
            assert.deepEqual(await ingest(db, value), { ok: false, error: 'invalid_mobile', value },
                `${JSON.stringify(value)} is a format refusal, not a placeholder`);
        }

        /* The Data Fill Rate rule is SEPARATE and still applies here: a number
           with a digit repeated six or more times is reachable but refused by
           the register's own owner rule, with its own answer. */
        assert.deepEqual(await ingest(db, '9922000000'), { ok: false, error: 'repeated_digit', value: '9922000000' });
        assert.equal(linkableMobile('9922000000'), '9922000000', 'and it is still a reachable number for linking');

        /* +91, spaces and dashes are ONE lead, not a second person: the
           number is normalised to its last ten digits before it is stored,
           so the "logged once" rule really catches the second spelling. */
        const prefixed = await ingest(db, '+91 90123 45671');
        assert.equal(prefixed.ok, true, JSON.stringify(prefixed));
        const stored = (await db.query(
            'SELECT referred_mobile FROM customer_reference.referrals ORDER BY id DESC LIMIT 1')).rows[0].referred_mobile;
        assert.equal(stored, '9012345671', 'stored as the normalised 10 digits');
        const again = await ingest(db, '9012345671');
        assert.equal(again.ok, false);
        assert.equal(again.error, 'duplicate_mobile', 'the plain spelling is the same lead');
    });
