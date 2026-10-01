/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): customer
 * identity across showrooms, auto-linked on the MOBILE NUMBER ALONE.
 *
 * A wrong link merges two real people into one profile, so this suite is
 * written around that failure:
 *   - two showrooms' customer IDs carrying the same REAL mobile read as ONE
 *     profile, oldest creation date leading ("Customer since"), each showroom
 *     listed below it;
 *   - a JUNK mobile NEVER links: every all-same-digit number (9999999999 above
 *     all), the straight runs, a short number and a blank one, each shared by
 *     several customers, still leave every profile standing alone;
 *   - an admin UNLINK splits an auto-linked pair again and the override wins;
 *     a manual LINK joins two records the mobile does not join, across
 *     showrooms; a self-link is refused; every change is one appended,
 *     audited row and the history keeps both;
 *   - the admin review list names only the auto-linked groups whose names
 *     differ clearly, and never splits anything;
 *   - the C360 role scope still binds: a branch manager sees only the linked
 *     records of their own showrooms, and only super_admin / admin may write;
 *   - the SQL form of the mobile rule agrees with the JavaScript form for
 *     every junk number and a sample of real ones.
 *
 * PostgreSQL part: an empty loopback sunaar_identity_test_* database named by
 * CUSTOMER_IDENTITY_TEST_URL. It applies the production DDL plus the new
 * migration twice, seeds synthetic customers and writes nothing else.
 * Offline part (no database): the entity-type and key validation.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { linkedIdentity } from '../src/services/crmCustomer.service.js';
import {
    changeLink, IDENTITY_LINK_ENTITY, linkHistory, linkReview, parseLinkChange, resetLinkOverrideCache,
} from '../src/services/crmLinkOverrides.service.js';
import { linkableMobile, MOBILE_JUNK_NUMBERS } from '../src/services/mobileIdentity.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const OWNER = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Synthetic owner' };
const ADMIN = { role: 'admin', account_type: 'admin', sub: 2, full_name: 'Synthetic admin' };
const BRANCH_MANAGER = { role: 'branch_manager', account_type: 'employee', sub: 31, full_name: 'Synthetic manager', branch_ids: [7] };
const RSO = { role: 'user', account_type: 'employee', sub: 32, emp_code: '77', full_name: 'Synthetic RSO', branch_ids: [7] };
const key = (label) => `ob23-${label}-${'x'.repeat(20)}`.slice(0, 60);

/* ─── Offline: validation that never opens a database ─────────────────── */

test('an identity override names a customer record, and only link or unlink', () => {
    const base = { entityType: IDENTITY_LINK_ENTITY, action: 'unlink', reason: 'Shared family number', requestKey: key('parse') };
    assert.deepEqual(parseLinkChange({ ...base, entityKey: '8/0044' }), {
        entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0044', action: 'unlink', customerKey: null,
        reason: 'Shared family number', requestKey: key('parse'),
    });
    for (const entityKey of ['', '  ', 'not-a-customer', '0/0012', 'abc/0012', '7', '7/']) {
        assert.throws(() => parseLinkChange({ ...base, entityKey }), { status: 400, field: 'entityKey' }, `${JSON.stringify(entityKey)} is refused`);
    }
    assert.throws(() => parseLinkChange({ ...base, entityType: 'nonsense', entityKey: '8/0044' }), { status: 400, field: 'entityType' });
    /* A link names the customer it joins; an unlink names nobody. */
    assert.throws(() => parseLinkChange({ ...base, entityKey: '8/0044', action: 'link' }), { status: 400, field: 'customerId' });
    assert.throws(() => parseLinkChange({ ...base, entityKey: '8/0044', customerId: '7/0012' }), { status: 400, field: 'customerId' });
    /* A reason is mandatory, as for every other override. */
    assert.throws(() => parseLinkChange({ ...base, entityKey: '8/0044', reason: '' }), { status: 400, field: 'reason' });
});

/* ─── PostgreSQL ──────────────────────────────────────────────────────── */

const disposable = await requireDisposableUrl('CUSTOMER_IDENTITY_TEST_URL', /^sunaar_identity_test_[a-z0-9_]+$/);
const sqlFile = async (relative) => fs.readFile(new URL(relative, import.meta.url), 'utf8');

/* One real mobile shared across showrooms 7 and 8 (the people the rule must
   join), several junk numbers shared by several customers (the people it must
   never join), and a pair whose names differ clearly. */
const SEED_SQL = `
    INSERT INTO core.branches (id, code, name, is_active) VALUES
        (7, 'CHK', 'Synthetic showroom seven', TRUE),
        (8, 'DLK', 'Synthetic showroom eight', TRUE),
        (9, 'NRB', 'Synthetic showroom nine', TRUE);
    UPDATE core.branches SET opened_on = '2022-04-01';
    INSERT INTO crm.customers (branch_id, cust_id, name, mobile, rso_name, rso_emp_code, created_date) VALUES
        -- One person, three showrooms, one real mobile. Showroom 9 is the oldest ID.
        (7, '0012', 'Asha Synthetic',        '9812345678', 'Synthetic RSO', 77, '2024-04-02'),
        (8, '0044', 'Asha Synthetic',        '+91 98123 45678', 'Delhi RSO', 66, '2023-01-09'),
        (9, '0101', 'Asha Synthetic',        '09812345678', 'NRB RSO',  55, '2022-06-15'),
        -- The placeholder staff type. Three customers, three different people.
        (7, '0900', 'Placeholder One',       '9999999999', 'Synthetic RSO', 77, '2024-05-01'),
        (8, '0901', 'Placeholder Two',       '9999999999', 'Delhi RSO', 66, '2024-05-02'),
        (9, '0902', 'Placeholder Three',     '9999999999', 'NRB RSO',  55, '2024-05-03'),
        -- Other junk: a straight run up, a straight run down, all zeros.
        (7, '0910', 'Run Up One',            '1234567890', 'Synthetic RSO', 77, '2024-05-04'),
        (8, '0911', 'Run Up Two',            '1234567890', 'Delhi RSO', 66, '2024-05-05'),
        (7, '0920', 'Run Down One',          '9876543210', 'Synthetic RSO', 77, '2024-05-06'),
        (8, '0921', 'Run Down Two',          '9876543210', 'Delhi RSO', 66, '2024-05-07'),
        (7, '0930', 'Zeroes One',            '0000000000', 'Synthetic RSO', 77, '2024-05-08'),
        (8, '0931', 'Zeroes Two',            '0000000000', 'Delhi RSO', 66, '2024-05-09'),
        -- Short and blank: nothing to link on.
        (7, '0940', 'Short One',             '98123', 'Synthetic RSO', 77, '2024-05-10'),
        (8, '0941', 'Short Two',             '98123', 'Delhi RSO', 66, '2024-05-11'),
        (7, '0950', 'Blank One',             NULL, 'Synthetic RSO', 77, '2024-05-12'),
        (8, '0951', 'Blank Two',             '', 'Delhi RSO', 66, '2024-05-13'),
        -- A real shared number whose names differ clearly: the review list.
        (7, '0960', 'Vipin Kumar',           '9811112222', 'Synthetic RSO', 77, '2024-06-01'),
        (8, '0961', 'Sunita Devi',           '9811112222', 'Delhi RSO', 66, '2024-06-02'),
        -- A real shared number whose names only differ by a surname: NOT listed.
        (7, '0970', 'Meera',                 '9822223333', 'Synthetic RSO', 77, '2024-06-03'),
        (8, '0971', 'Meera Sharma',          '9822223333', 'Delhi RSO', 66, '2024-06-04'),
        -- Two records the mobile does NOT join: the manual-link case.
        (7, '0980', 'Nikhil Synthetic',      '9833334444', 'Synthetic RSO', 77, '2024-07-01'),
        (9, '0981', 'Nikhil Synthetic',      '9844445555', 'NRB RSO',  55, '2024-07-02'),
        -- One person across three showrooms where TWO are joined by the mobile
        -- and the THIRD is an admin's manual link onto one of them. The oldest
        -- ID of the three is the manually linked one, so "Customer since" is a
        -- different answer depending on whether the manual member is found.
        (7, '0990', 'Rekha Synthetic',       '9855556666', 'Synthetic RSO', 77, '2024-08-01'),
        (8, '0991', 'Rekha Synthetic',       '9855556666', 'Delhi RSO', 66, '2024-08-02'),
        (9, '0992', 'Rekha Synthetic',       '9866667777', 'NRB RSO',  55, '2021-05-05');
`;

test('customer identity across showrooms', { skip: disposable.skip }, async (t) => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalLog = console.log;
    after(async () => {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        console.log = originalLog;
        await disposable.close();
        await pool.end().catch(() => {});
    });

    console.log = () => {};
    await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA collections;
        CREATE SCHEMA sales; CREATE SCHEMA payments; CREATE SCHEMA audit;
        CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
            city TEXT, state VARCHAR(80), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE TABLE inventory.stock_snapshots (_branch_id INTEGER, snapshot_date DATE);
        CREATE TABLE collections.daily_performance (_branch_id INTEGER, collection_date DATE);
        CREATE TABLE sales.transactions (_branch_id INTEGER, sale_date DATE);
        CREATE TABLE payments.collections (_branch_id INTEGER, invoice_date DATE);`);
    // Production DDL in migrate.js order; the roster view has NO is_active filter of its own.
    for (const file of ['../db/crm-schema.sql', '../db/migrations/2026_09_21_customer_link_overrides.sql',
        '../db/migrations/2026_09_25_customer_identity_links.sql', '../db/migrations/2026_08_19_branch_roster.sql']) {
        await db.query(await sqlFile(file));
    }
    await db.query(SEED_SQL);
    pool.query = db.query.bind(db);
    pool.connect = db.connect.bind(db);
    resetLinkOverrideCache();

    const customersChecksum = async () => (await db.query(
        `SELECT md5(string_agg(t.row, '|' ORDER BY t.row))::text AS sum
           FROM (SELECT (c.branch_id::text||c.cust_id||COALESCE(c.name,'')||COALESCE(c.mobile,'')||COALESCE(c.created_date::text,'')) AS row
                   FROM crm.customers c) t`)).rows[0].sum;
    const beforeCustomers = await customersChecksum();
    const events = async () => Number((await db.query('SELECT COUNT(*)::int AS n FROM crm.customer_link_overrides')).rows[0].n);
    const identityOf = async (user, uniqueCustomerId) => {
        const { rows } = await db.query('SELECT id, unique_customer_id, mobile FROM crm.customers WHERE unique_customer_id = $1', [uniqueCustomerId]);
        return linkedIdentity(user, rows[0]);
    };
    const keysOf = (block) => block.records.map((record) => record.unique_customer_id).sort();

    await t.test('the migration re-applies as a no-op and opens exactly one more entity type', async () => {
        await db.query(await sqlFile('../db/migrations/2026_09_25_customer_identity_links.sql'));
        await db.query(await sqlFile('../db/migrations/2026_09_25_customer_identity_links.sql'));
        const check = (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE conrelid = 'crm.customer_link_overrides'::regclass AND conname = 'customer_link_overrides_entity_type_check'`)).rows[0].def;
        assert.match(check, /'bill'/);
        assert.match(check, /'kitty_account'/);
        assert.match(check, /'customer_identity'/);
        const indexes = (await db.query(`SELECT indexname FROM pg_indexes
             WHERE schemaname = 'crm' AND tablename = 'customer_link_overrides' AND indexname = 'idx_customer_link_overrides_identity'`)).rows;
        assert.equal(indexes.length, 1, 'the identity index exists once after two runs');
        /* The identity key CHECK: a bill key is not a customer key. */
        await assert.rejects(db.query(`INSERT INTO crm.customer_link_overrides
            (entity_type, entity_key, action, customer_id, previous_customer_id, previous_link_method, reason,
             actor_type, actor_id, request_key, request_fingerprint, result)
            VALUES ('customer_identity', 'not-a-customer-key', 'unlink', NULL,
                    (SELECT id FROM crm.customers WHERE unique_customer_id = '7/0012'), 'direct', 'x',
                    'admin', 1, 'aaaaaaaaaaaaaaaa', repeat('a', 64), '{}'::jsonb)`), /identity_key_check/);
    });

    await t.test('the database rule and the service rule reject exactly the same numbers', async () => {
        const samples = [...MOBILE_JUNK_NUMBERS, '9812345678', '6012345987', '9922000000', '9182888888', '5812345678', '98123', ''];
        const { rows } = await db.query(`SELECT s.value,
                   (CASE WHEN (CASE WHEN length(regexp_replace(COALESCE(s.value, ''), '\\D', '', 'g')) >= 10
                                    THEN right(regexp_replace(COALESCE(s.value, ''), '\\D', '', 'g'), 10) END) ~ '^[6-9][0-9]{9}$'
                         THEN right(regexp_replace(COALESCE(s.value, ''), '\\D', '', 'g'), 10) END) AS shaped
              FROM unnest($1::text[]) AS s(value)`, [samples]);
        for (const row of rows) {
            const inJs = linkableMobile(row.value);
            const junk = MOBILE_JUNK_NUMBERS.includes(String(row.value));
            const inDb = junk ? null : row.shaped;
            assert.equal(inJs, inDb, `${JSON.stringify(row.value)}: the database and the service agree`);
        }
    });

    await t.test('two showrooms with the same real mobile read as one profile, oldest ID leading', async () => {
        const block = await identityOf(OWNER, '7/0012');
        assert.equal(block.status, 'ok');
        assert.equal(block.mobile_linkable, true);
        assert.equal(block.not_linkable_reason, null);
        assert.deepEqual(keysOf(block), ['7/0012', '8/0044', '9/0101']);
        assert.equal(block.auto_linked, true, 'the mobile number put the other showrooms here');
        assert.equal(block.manually_linked, false);
        assert.equal(block.linked_records, 2);
        assert.equal(block.showrooms, 3);
        /* Every spelling of the number normalises to the same link key. */
        assert.deepEqual(block.records.filter((row) => !row.is_self).map((row) => row.link_method), ['mobile', 'mobile']);
        assert.equal(block.records.find((row) => row.is_self).link_method, 'self');
        /* "Customer since": the OLDEST showroom customer ID creation date. */
        assert.deepEqual(block.customer_since, {
            date: '2022-06-15', unique_customer_id: '9/0101', branch_code: 'NRB', branch_name: 'Synthetic showroom nine',
            basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids',
        });
        /* Each showroom keeps its own ID and its own date, oldest first. */
        assert.deepEqual(block.records.map((row) => [row.branch_code, row.customer_id, row.created_date]), [
            ['NRB', '0101', '2022-06-15'], ['DLK', '0044', '2023-01-09'], ['CHK', '0012', '2024-04-02']]);
        /* Opened from any of the three, the profile is the same person. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '8/0044')), ['7/0012', '8/0044', '9/0101']);
        assert.deepEqual(keysOf(await identityOf(OWNER, '9/0101')), ['7/0012', '8/0044', '9/0101']);
    });

    await t.test('a junk mobile NEVER links, whoever shares it', async () => {
        const cases = [
            ['7/0900', 'all_same_digit'], ['8/0901', 'all_same_digit'], ['9/0902', 'all_same_digit'],
            ['7/0910', 'straight_run'], ['8/0911', 'straight_run'],
            ['7/0920', 'straight_run'], ['8/0921', 'straight_run'],
            ['7/0930', 'all_same_digit'], ['8/0931', 'all_same_digit'],
            ['7/0940', 'shorter_than_10_digits'], ['8/0941', 'shorter_than_10_digits'],
            ['7/0950', 'blank'], ['8/0951', 'blank'],
        ];
        for (const [uniqueCustomerId, reason] of cases) {
            const block = await identityOf(OWNER, uniqueCustomerId);
            assert.deepEqual(keysOf(block), [uniqueCustomerId], `${uniqueCustomerId} stands alone`);
            assert.equal(block.auto_linked, false, `${uniqueCustomerId} never auto-links`);
            assert.equal(block.linked_records, 0);
            assert.equal(block.mobile_linkable, false, `${uniqueCustomerId} has no linkable mobile`);
            assert.equal(block.not_linkable_reason, reason, `${uniqueCustomerId} says why`);
            /* Its own creation date still leads: a profile of one is a profile. */
            assert.equal(block.customer_since.unique_customer_id, uniqueCustomerId);
        }
    });

    await t.test('the review list names only groups whose names differ clearly, and splits nothing', async () => {
        const review = await linkReview({ user: OWNER, type: IDENTITY_LINK_ENTITY });
        const keys = review.rows.map((row) => row.entity_key).sort();
        assert.deepEqual(keys, ['7/0960', '8/0961'], 'only the clearly different names are listed');
        assert.equal(review.rows.every((row) => row.reason === 'name_differs'), true);
        assert.equal(review.rows.every((row) => row.group_records === 2), true);
        assert.equal(review.rows.every((row) => row.link_method === 'mobile'), true);
        assert.equal(review.summary.open.name_differs, 2);
        assert.equal(review.type, IDENTITY_LINK_ENTITY);
        assert.equal(review.perPage, PAGINATION_PAGE_SIZE, 'the fixed-page footer');
        /* Nothing was split: the pair is still one profile. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '7/0960')), ['7/0960', '8/0961']);
        /* "Meera" beside "Meera Sharma" is one name containing the other. */
        assert.equal(keys.includes('7/0970'), false, 'a surname added is not two people');
        assert.deepEqual(keysOf(await identityOf(OWNER, '7/0970')), ['7/0970', '8/0971']);
        assert.equal(await events(), 0, 'the review list writes nothing');
    });

    await t.test('an admin unlink splits the pair again and the override wins', async () => {
        await assert.rejects(changeLink({ user: BRANCH_MANAGER, entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0961',
            action: 'unlink', reason: 'Shared family number', requestKey: key('manager') }), { status: 403 });
        await assert.rejects(changeLink({ user: RSO, entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0961',
            action: 'unlink', reason: 'Shared family number', requestKey: key('rso') }), { status: 403 });
        assert.equal(await events(), 0, 'a refused change writes nothing');

        const result = await changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0961',
            action: 'unlink', reason: 'Mother and daughter share one number', requestKey: key('unlink') });
        assert.equal(result.action, 'unlink');
        assert.equal(result.link_method, 'unlinked');
        assert.equal(result.replayed, false);
        assert.equal(result.previous.link_method, 'direct', 'the automatic mobile link is what it replaced');
        assert.equal(result.previous.unique_customer_id, '7/0960');
        assert.equal(await events(), 1, 'exactly one appended row');

        /* Both sides now stand alone. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '8/0961')), ['8/0961']);
        assert.deepEqual(keysOf(await identityOf(OWNER, '7/0960')), ['7/0960']);
        const split = await identityOf(OWNER, '8/0961');
        assert.equal(split.auto_linked, false);
        assert.equal(split.override.action, 'unlink');
        assert.equal(split.override.reason, 'Mother and daughter share one number');
        assert.equal(split.override.actor_name, 'Synthetic admin');
        assert.equal(split.can_unlink, true);

        /* The same request replays; a different payload on that key is 409. */
        const replay = await changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0961',
            action: 'unlink', reason: 'Mother and daughter share one number', requestKey: key('unlink') });
        assert.equal(replay.replayed, true);
        assert.equal(await events(), 1);
        await assert.rejects(changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '8/0961',
            action: 'unlink', reason: 'A different reason', requestKey: key('unlink') }), { status: 409 });

        /* The history keeps the change, with its actor and reason. */
        const history = await linkHistory({ user: OWNER, type: IDENTITY_LINK_ENTITY, key: '8/0961' });
        assert.equal(history.total, 1);
        assert.equal(history.rows[0].action, 'unlink');
        assert.equal(history.rows[0].actor_name, 'Synthetic admin');
        assert.equal(history.rows[0].actor_role, 'admin');
        assert.equal(history.rows[0].previous.customer.unique_customer_id, '7/0960');

        /* Unlinking a record that is not linked to anybody changes nothing. */
        await assert.rejects(changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '7/0900',
            action: 'unlink', reason: 'Nothing to undo', requestKey: key('nothing') }),
        { status: 409, errorCode: 'link_unchanged' });
        assert.equal(await events(), 1);
    });

    await t.test('an admin link joins records the mobile does not join, across showrooms', async () => {
        await assert.rejects(changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '9/0981',
            action: 'link', customerId: '9/0981', reason: 'Itself', requestKey: key('self') }),
        { status: 409, errorCode: 'identity_self_link' });

        const result = await changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '9/0981',
            action: 'link', customerId: '7/0980', reason: 'Same person, two numbers, confirmed at the counter',
            requestKey: key('manual-link') });
        assert.equal(result.action, 'link');
        assert.equal(result.link_method, 'manual');
        assert.equal(result.unique_customer_id, '7/0980');
        assert.equal(result.previous.link_method, 'none', 'the mobile linked it to nobody');

        const joined = await identityOf(OWNER, '7/0980');
        assert.deepEqual(keysOf(joined), ['7/0980', '9/0981']);
        assert.equal(joined.manually_linked, true);
        assert.equal(joined.auto_linked, false, 'the mobile did not do this');
        assert.equal(joined.records.find((row) => row.unique_customer_id === '9/0981').link_method, 'manual');
        /* Opened from the other side the same pair reads back. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '9/0981')), ['7/0980', '9/0981']);
        /* The oldest ID still leads. */
        assert.equal(joined.customer_since.unique_customer_id, '7/0980');
        assert.equal(await events(), 2);
    });

    /* The linked identity must NOT depend on which showroom record you opened.
       A and B are joined by one real mobile; an admin links C onto B. Resolving
       the manual link against the anchor ALONE made C invisible from A, so one
       person had two different linked-showroom lists and two different
       "Customer since" dates on the same screen (OB-18 (2)). The manual branch
       resolves against the whole automatic group instead — still ONE hop: C's
       own mobile group is never followed from here. */
    await t.test('the linked identity is identical opened from every member, auto or manual', async () => {
        /* A and B first: the mobile alone. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '7/0990')), ['7/0990', '8/0991']);

        const result = await changeLink({ user: ADMIN, entityType: IDENTITY_LINK_ENTITY, entityKey: '9/0992',
            action: 'link', customerId: '8/0991', reason: 'Same person, older ID at the third showroom',
            requestKey: key('group-manual-link') });
        assert.equal(result.link_method, 'manual');

        const expected = ['7/0990', '8/0991', '9/0992'];
        for (const entry of expected) {
            const block = await identityOf(OWNER, entry);
            assert.deepEqual(keysOf(block), expected, `opened from ${entry} the same person reads back`);
            assert.equal(block.customer_since.unique_customer_id, '9/0992',
                `opened from ${entry} "Customer since" is the oldest linked ID`);
            assert.equal(block.customer_since.date, '2021-05-05', `opened from ${entry} the date agrees`);
            assert.equal(block.showrooms, 3, `opened from ${entry} the showroom count agrees`);
        }
        /* One hop, never transitive: 9/0992's own mobile brings nobody else in,
           and nothing was merged in the customer master. */
        assert.equal((await identityOf(OWNER, '7/0990')).records.find((row) => row.unique_customer_id === '9/0992').link_method, 'manual');
        assert.equal(await events(), 3, 'exactly one more audited row');
    });

    /* The whole migration RUN has to stay re-runnable, not just each file:
       migrate.js applies every file on every run with no tracking table, and
       2026_09_21 owns the entity_type CHECK that 2026_09_25 widens. With an
       identity override row present, re-adding the two-value list would abort
       with 23514 and the next deploy's migration run would fail permanently. */
    await t.test('re-applying the earlier link-override migration is still a no-op once identity rows exist', async () => {
        assert.ok(await events() > 0, 'there is at least one customer_identity row to violate the narrow CHECK');
        const identityRows = Number((await db.query(
            `SELECT COUNT(*)::int AS n FROM crm.customer_link_overrides WHERE entity_type = 'customer_identity'`)).rows[0].n);
        assert.ok(identityRows > 0, 'and it really is a customer_identity row');
        const before = await events();
        for (const file of ['../db/migrations/2026_09_21_customer_link_overrides.sql',
            '../db/migrations/2026_09_25_customer_identity_links.sql']) {
            await db.query(await sqlFile(file));
        }
        const check = (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE conrelid = 'crm.customer_link_overrides'::regclass AND conname = 'customer_link_overrides_entity_type_check'`)).rows[0].def;
        assert.match(check, /'customer_identity'/, 'the widened list survived the earlier file re-running');
        assert.match(check, /'bill'/);
        assert.match(check, /'kitty_account'/);
        assert.equal(await events(), before, 'the re-run wrote nothing');
    });

    await t.test('the C360 role scope still binds every listed record', async () => {
        /* A branch manager of showroom 7 sees only showroom 7's record of the
           three-showroom person; the profile never names a record they could
           not already open. */
        const manager = await identityOf(BRANCH_MANAGER, '7/0012');
        assert.deepEqual(keysOf(manager), ['7/0012']);
        assert.equal(manager.showrooms, 1);
        assert.equal(manager.customer_since.unique_customer_id, '7/0012', 'the oldest ID the viewer may see');
        assert.equal(manager.can_unlink, false, 'only super admins and admins may unlink');
        const rso = await identityOf(RSO, '7/0012');
        assert.deepEqual(keysOf(rso), ['7/0012']);
        assert.equal(rso.can_unlink, false);
        /* The owner still sees all three. */
        assert.deepEqual(keysOf(await identityOf(OWNER, '7/0012')), ['7/0012', '8/0044', '9/0101']);
        /* Only super_admin and admin may open the identity review list. */
        await assert.rejects(linkReview({ user: BRANCH_MANAGER, type: IDENTITY_LINK_ENTITY }), { status: 403 });
    });

    await t.test('no customer master row was written', async () => {
        assert.equal(await customersChecksum(), beforeCustomers, 'customers are never merged or edited');
        /* Three audited rows now: the unlink, the cross-showroom manual link and
           the manual link that proves the identity is the same from every
           member. Re-applying both migrations wrote none of them. */
        assert.equal(await events(), 3, 'only the three audited override rows exist');
    });
});
