/* U170 (W9-02 follow-up 11) — a deactivated showroom takes no new referral.

   Owner decision (batch 7): deactivated showrooms are excluded from new work,
   and a referral is new work. customer_reference.ingest_referral() refuses a
   showroom whose core.branches.is_active is FALSE before any insert, so the
   n8n form, the in-app create (admins skip the service-level active check)
   and the admin bulk import (ingest_referral_bulk loops over ingest_referral)
   all inherit the rule.

   PostgreSQL part: set CUSTOMER_REFERENCE_TEST_URL to a newly created EMPTY
   loopback database named sunaar_customer_reference_test_<suffix>. The
   shared guard (helpers/disposableDatabase.js) refuses anything else and
   skips when the database is missing or not empty. The suite builds a
   production-shaped core.branches / hr.employees fixture, applies the real
   backend/db/customer-reference-schema.sql (twice, to prove it is
   idempotent) and never touches the application pool. Drop the database
   afterwards. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('CUSTOMER_REFERENCE_TEST_URL', /^sunaar_customer_reference_test_[a-z0-9_]+$/);
after(() => disposable.close());

const DB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db');
const SCHEMA_FILE = path.join(DB_DIR, 'customer-reference-schema.sql');
/* OB-23: ingest_referral() now calls the ONE shared reachability rule
   (crm.linkable_mobile / crm.junk_mobile) instead of hand-writing it, so this
   suite applies the real migration that defines it. It creates no table and
   is idempotent, so applying it twice with the schema below stays a no-op. */
const MOBILE_RULE_FILE = path.join(DB_DIR, 'migrations', '2026_09_26_shared_mobile_rule.sql');
const CRM_SCHEMA_FILE = path.join(DB_DIR, 'crm-schema.sql');

/* ingest_referral() also applies the SEPARATE Data Fill Rate rule,
   crm.valid_mobile(). It is taken from the REAL crm-schema.sql rather than
   written into this fixture: applying that whole file would pull in the CRM
   master, and a hand-copied function would prove nothing. */
const validMobileDdl = async () => {
    const schema = await fs.readFile(CRM_SCHEMA_FILE, 'utf8');
    const start = schema.indexOf('CREATE OR REPLACE FUNCTION crm.valid_mobile(p TEXT)');
    assert.ok(start >= 0, 'crm.valid_mobile is still defined in crm-schema.sql');
    const end = schema.indexOf('$fn$;', start);
    assert.ok(end > start, 'crm.valid_mobile has a closing $fn$;');
    return schema.slice(start, end + '$fn$;'.length);
};

/* Production-shaped: the columns and constraints of backend/db/schema.sql
   that ingest_referral and its views read. One showroom is closed. */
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
INSERT INTO core.branches (id, code, name, is_active) VALUES
    (1, 'OPEN1', 'Synthetic Open Showroom', TRUE),
    (2, 'SHUT2', 'Synthetic Closed Showroom', FALSE);
INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
    ('4101', 'Synthetic RSO Open', 'rso.open@example.invalid', 'x', 'user', 1),
    ('4102', 'Synthetic RSO Closed', 'rso.closed@example.invalid', 'x', 'user', 2);
`;

const ingest = async (db, showroom, mobile, source = 'n8n') => (await db.query(
    `SELECT customer_reference.ingest_referral($1, '2026-09-13', $2, 'Form Name', 'Synthetic Referrer',
            'Synthetic Customer', $3, $4) AS receipt`,
    [showroom, showroom === 'SHUT2' ? '4102' : '4101', mobile, source],
)).rows[0].receipt;

const referralCount = async (db) => (await db.query('SELECT COUNT(*)::int AS n FROM customer_reference.referrals')).rows[0].n;

test('ingest_referral refuses a deactivated showroom before any insert; an active one still inserts', { skip: disposable.skip }, async () => {
    const db = disposable.pool;
    const ddl = await fs.readFile(SCHEMA_FILE, 'utf8');
    const mobileRule = await fs.readFile(MOBILE_RULE_FILE, 'utf8');
    await db.query(FIXTURE_SQL);
    await db.query(mobileRule);
    await db.query(mobileRule); // idempotent: CREATE SCHEMA IF NOT EXISTS + CREATE OR REPLACE
    await db.query(await validMobileDdl());
    await db.query(ddl);
    await db.query(ddl); // CREATE OR REPLACE / IF NOT EXISTS: a re-run changes nothing

    assert.deepEqual(await ingest(db, 'SHUT2', '9123456780'),
        { ok: false, error: 'inactive_showroom', value: 'SHUT2' });
    assert.deepEqual(await ingest(db, 'shut2 ', '9123456780', 'app'),
        { ok: false, error: 'inactive_showroom', value: 'shut2 ' }, 'the code match is case- and space-insensitive');
    assert.equal(await referralCount(db), 0, 'nothing is inserted for a closed showroom');

    const opened = await ingest(db, 'OPEN1', '9123456780');
    assert.equal(opened.ok, true);
    assert.equal(opened.action, 'inserted');
    assert.equal(opened.branch_id, 1);
    assert.equal(opened.rso_name, 'Synthetic RSO Open', 'the RSO name still comes from the org master');
    assert.equal(await referralCount(db), 1);

    // Unknown codes keep their own error; the closed check never masks it.
    assert.deepEqual(await ingest(db, 'NOPE9', '9234567801'), { ok: false, error: 'unknown_showroom', value: 'NOPE9' });
});

test('ingest_referral_bulk reports a closed showroom row as skipped and still imports the rest', { skip: disposable.skip }, async () => {
    const db = disposable.pool;
    const before = await referralCount(db);
    const rows = [
        { showroom: 'OPEN1', date: '2026-09-14', emp_code: '4101', emp_name: 'x', referrer: 'Synthetic Referrer', referred_name: 'Bulk Open', mobile: '9345678012' },
        { showroom: 'SHUT2', date: '2026-09-14', emp_code: '4102', emp_name: 'x', referrer: 'Synthetic Referrer', referred_name: 'Bulk Closed', mobile: '9456780123' },
        { showroom: 'OPEN1', date: '2026-09-14', emp_code: '4101', emp_name: 'x', referrer: 'Synthetic Referrer', referred_name: 'Bulk Open 2', mobile: '9567801234' },
    ];
    const result = (await db.query('SELECT customer_reference.ingest_referral_bulk($1::jsonb) AS result', [JSON.stringify(rows)])).rows[0].result;
    assert.deepEqual(result, {
        inserted: 2, updated: 0, skipped: 1,
        errors: [{ idx: 2, error: 'inactive_showroom', existing: null }],
    });
    assert.equal(await referralCount(db), before + 2);
    const closedRows = (await db.query(
        `SELECT COUNT(*)::int AS n FROM customer_reference.referrals WHERE branch_id = 2`)).rows[0].n;
    assert.equal(closedRows, 0, 'no referral was written against the closed showroom');

    // Reactivating the showroom makes it take new referrals again.
    await db.query(`UPDATE core.branches SET is_active = TRUE WHERE code = 'SHUT2'`);
    const reopened = await ingest(db, 'SHUT2', '9456780123');
    assert.equal(reopened.ok, true);
    assert.equal(reopened.branch_id, 2);
});
