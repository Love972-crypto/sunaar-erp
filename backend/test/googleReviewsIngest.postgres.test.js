import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* U164 (W9-01 follow-up 6). A Google-review re-sync must never wipe a manual
   RSO mapping. googleReviews.service.js assignRso stamps rso_assigned_at for
   both an assign and an admin clear, and those mappings feed the RSO review
   counts in scoring. Both upsert paths are proved on a real PostgreSQL:
   google_reviews.ingest_review() (the n8n live path, loaded from
   db/google-reviews-schema.sql) and the ON CONFLICT statement of
   scripts/import-google-reviews.js (lifted from the script source and executed
   with bound parameters; the script itself is never run because it opens the
   project database).

   Runs only against a newly created empty loopback database named
   sunaar_greviews_test_* (GOOGLE_REVIEWS_INGEST_TEST_URL). The shared guard
   never creates, reuses or drops a database. */
const disposable = await requireDisposableUrl('GOOGLE_REVIEWS_INGEST_TEST_URL', /^sunaar_greviews_test_[a-z0-9_]+$/);
after(() => disposable.close());
const skip = disposable.skip;
const db = disposable.pool;

const schemaUrl = new URL('../db/google-reviews-schema.sql', import.meta.url);
const scriptUrl = new URL('../scripts/import-google-reviews.js', import.meta.url);

before(async () => {
    if (skip) return;
    await db.query(`
        CREATE SCHEMA core;
        CREATE SCHEMA hr;
        CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code TEXT NOT NULL, full_name TEXT, branch_id INTEGER);
        INSERT INTO core.branches VALUES (7, 'TST', 'Synthetic showroom', TRUE);
        INSERT INTO hr.employees VALUES
            (1, '185', 'Synthetic RSO One', 7),
            (2, '186', 'Synthetic RSO Two', 7);`);
    await db.query(await readFile(schemaUrl, 'utf8'));
});

let serial = 0;
// Each case uses its own review identity so the cases never interfere.
const review = () => {
    serial += 1;
    return { ts: `2026-09-0${serial}T10:15:00.000Z`, name: `Synthetic reviewer ${serial}` };
};

const ingest = async ({ ts, name }, { comment = 'Nice', reply = 'Thank you', rating = 'FIVE', rsoName = '', empCode = '' } = {}) => {
    const { rows } = await db.query(
        `SELECT google_reviews.ingest_review($1,$2,$3,$4,$5,$6,$7,$8,'test') AS receipt`,
        ['TST', ts, name, comment, reply, rating, rsoName, empCode]);
    assert.equal(rows[0].receipt.ok, true, JSON.stringify(rows[0].receipt));
    return rows[0].receipt;
};

const stored = async ({ ts, name }) => (await db.query(
    `SELECT id, comment, reply, rating, rating_raw, rso_name, rso_emp_code, rso_assigned_at
       FROM google_reviews.reviews WHERE branch_id = 7 AND review_ts = $1 AND customer_name = $2`,
    [ts, name])).rows[0];

// The same UPDATE assignRso runs (googleReviews.service.js): emp code, who and when.
const assignByHand = (id, emp) => db.query(
    `UPDATE google_reviews.reviews
        SET rso_emp_code = $2, rso_assigned_by = 'fixture-admin@example.invalid', rso_assigned_at = NOW()
      WHERE id = $1`, [id, emp]);

// The import script's upsert, taken verbatim from its source.
const scriptUpsert = async () => {
    const source = await readFile(scriptUrl, 'utf8');
    const match = source.match(/`(INSERT INTO google_reviews\.reviews[\s\S]*?RETURNING \(xmax = 0\) AS is_insert)`/);
    assert.ok(match, 'import-google-reviews.js still carries its INSERT … ON CONFLICT statement');
    return match[1];
};
const importRow = async (sql, { ts, name }, { comment = 'Nice', reply = null, rating = 5, rsoName = null, empCode = null } = {}) =>
    (await db.query(sql, [7, ts, name, comment, reply, rating, rating == null ? null : 'FIVE',
        rsoName, empCode, 'TST', 'synthetic.xlsx', JSON.stringify({ synthetic: true })])).rows[0];

test('a hand-assigned RSO survives a re-sync that carries a blank RSO', { skip }, async () => {
    const key = review();
    await ingest(key, { rsoName: 'Anu' });
    const first = await stored(key);
    assert.equal(first.rso_emp_code, null);
    assert.equal(first.rso_assigned_at, null);

    await assignByHand(first.id, 185);
    const receipt = await ingest(key, { rsoName: '', empCode: '' });
    assert.equal(receipt.action, 'updated');
    const after = await stored(key);
    assert.equal(after.rso_emp_code, 185, 'the manual mapping is kept');
    assert.equal(after.rso_name, 'Anu', 'the stored RSO name is kept, not blanked by the sync');
    assert.ok(after.rso_assigned_at, 'the assignment stamp is untouched');
});

test('an admin clear is not repopulated by a sync that carries an emp code', { skip }, async () => {
    const key = review();
    await ingest(key, { empCode: '185' });
    const synced = await stored(key);
    assert.equal(synced.rso_emp_code, 185, 'an untouched review takes the synced emp code');
    assert.equal(synced.rso_name, 'Synthetic RSO One');

    await assignByHand(synced.id, null); // admin clear: emp NULL, rso_assigned_at set
    await ingest(key, { empCode: '185' });
    const after = await stored(key);
    assert.equal(after.rso_emp_code, null, 'a deliberate clear stays cleared');
    assert.ok(after.rso_assigned_at);
});

test('a review never assigned by hand still takes the synced RSO', { skip }, async () => {
    const key = review();
    await ingest(key, { rsoName: 'Anu' });
    await ingest(key, { empCode: '186' });
    const after = await stored(key);
    assert.equal(after.rso_emp_code, 186);
    assert.equal(after.rso_name, 'Synthetic RSO Two', 'the org-master name is used for a synced code');
    assert.equal(after.rso_assigned_at, null);
});

test('comment, reply and rating still update on a hand-assigned review', { skip }, async () => {
    const key = review();
    await ingest(key, { comment: 'Good', reply: null, rating: 'THREE' });
    const first = await stored(key);
    await assignByHand(first.id, 185);

    await ingest(key, { comment: 'Great service', reply: 'Thanks for visiting', rating: 'FIVE', empCode: '186' });
    const after = await stored(key);
    assert.equal(after.comment, 'Great service');
    assert.equal(after.reply, 'Thanks for visiting');
    assert.equal(after.rating, 5);
    assert.equal(after.rating_raw, 'FIVE');
    assert.equal(after.rso_emp_code, 185, 'the review body updates while the mapping is kept');
});

test('the Excel import upsert applies the same rule', { skip }, async () => {
    const sql = await scriptUpsert();

    const assigned = review();
    assert.equal((await importRow(sql, assigned, { rsoName: 'Anu' })).is_insert, true);
    await assignByHand((await stored(assigned)).id, 185);
    assert.equal((await importRow(sql, assigned, { comment: 'Edited', rating: 4 })).is_insert, false);
    let row = await stored(assigned);
    assert.equal(row.rso_emp_code, 185, 'a re-import keeps the manual mapping');
    assert.equal(row.rso_name, 'Anu');
    assert.equal(row.comment, 'Edited');
    assert.equal(row.rating, 4);

    const cleared = review();
    await importRow(sql, cleared, { empCode: 185, rsoName: 'Anu' });
    await assignByHand((await stored(cleared)).id, null);
    await importRow(sql, cleared, { empCode: 185, rsoName: 'Anu' });
    row = await stored(cleared);
    assert.equal(row.rso_emp_code, null, 'a re-import never repopulates an admin clear');

    const untouched = review();
    await importRow(sql, untouched, { rsoName: 'Anu' });
    await importRow(sql, untouched, { empCode: 186, rsoName: 'Ravi' });
    row = await stored(untouched);
    assert.equal(row.rso_emp_code, 186, 'an untouched review takes the imported RSO');
    assert.equal(row.rso_name, 'Ravi');
});

test('the schema file replays idempotently over itself', { skip }, async () => {
    await db.query(await readFile(schemaUrl, 'utf8'));
    const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM google_reviews.reviews');
    assert.ok(rows[0].n >= 4, 'replaying the DDL keeps every stored review');
});
