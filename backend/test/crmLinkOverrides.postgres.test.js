/* W10-02 (C360-07): authorised, audited manual link and unlink of bills and
 * Kitty accounts, with a review queue. Owner decisions OQ-04 (table
 * approved) and OQ-05 (owner decision 19-Sep-2026, eighth batch U207: super_admin
 * and admin only, no second approver, the same showroom only, no merges; no
 * longer provisional).
 *
 * Offline part (stubbed pool, no database): role policy before any query,
 * input validation, route guard, controller status codes, migration
 * registration and DDL idempotency shape, the record-without-showroom
 * wording per record type, the profile-summary label's fallbacks, and the
 * customer-level do-not-contact endpoint's input checks (U203: now enabled).
 *
 * PostgreSQL part: an empty loopback sunaar_links_test_* database named by
 * LINK_OVERRIDES_TEST_URL (DB_NAME must name the same database). It applies
 * the production DDL plus the new migration twice, seeds synthetic bills and
 * Kitty accounts, and proves:
 *   - linking an ambiguous bill adds it to the customer's profile, directory
 *     and bill detail with exactly one appended event;
 *   - the same requestKey replays the same result; a different payload with
 *     that key is 409; an unchanged link is 409 and writes nothing;
 *   - unlinking removes the bill from counts and the history keeps both rows;
 *   - a change that began first but got the record lock second is still
 *     the current state and the newest history row (events are ordered by
 *     the id taken under the record lock, not the transaction start time);
 *   - U202: the profile summary (lifetime totals, eligible purchases,
 *     category mix), the directory's eligible figures and cohort, and the
 *     Customer MIS (manually linked and manually unlinked bill counts, the
 *     unlinked and ambiguous buckets, new-within-history cohort) apply the
 *     current manual link, labelled source_links_then_current_manual_overrides
 *     with the corrections it includes; unlinking takes the bill back out;
 *     the Bills section's override SQL uses the indexes;
 *   - UPDATE, DELETE and TRUNCATE on the table raise 55000;
 *   - branch managers and RSOs get 403;
 *   - payments.collections, sales.transactions, Kitty accounts and customer
 *     masters are byte-for-byte unchanged (checksums);
 *   - without the migration every reader still answers on source links and
 *     says storage_not_configured;
 *   - U203: the customer-level do-not-contact endpoint is on: any staff
 *     member with access sets it with a reason, only branch_manager and above
 *     clear it for their own showrooms, each change writes one
 *     audit.entity_change_events row (customer_contact_restriction) and the
 *     customer records the source customer_profile.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    changeLink, canManageLinks, LINK_OVERRIDE_ROLES, LINK_POLICY, linkHistory, linkReview, parseLinkChange, parseReviewFilters,
    profileSummaryLinkBasis, resetLinkOverrideCache, withLinkOverrides,
} from '../src/services/crmLinkOverrides.service.js';
import {
    changeCustomerContactRestriction, customerBill, customerContactRestrictionReady, directory, relatedRecords,
} from '../src/services/crmCustomer.service.js';
import {
    getCustomer, getCustomerLinkHistory, getCustomerLinkReview, patchCustomerContactRestriction, postCustomerLink,
} from '../src/controllers/crm.controller.js';
import { CONTACT_RESTRICTION_SOURCES } from '../src/services/contactPrivacy.service.js';
import { ENTITY_TYPES } from '../src/services/entityChange.service.js';
import { customerProfile } from '../src/services/crmInsights.service.js';
import { customerMis } from '../src/services/crmCustomerMis.service.js';
import { todayIST } from '../src/services/customerPurchaseHistory.service.js';
import crmRouter from '../src/routes/crm.routes.js';
import { refreshAnalyticsCache } from '../src/services/paymentsStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const OWNER = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Synthetic owner' };
const ADMIN = { role: 'admin', account_type: 'admin', sub: 2, full_name: 'Synthetic admin' };
const BRANCH_MANAGER = { role: 'branch_manager', account_type: 'employee', sub: 31, full_name: 'Synthetic manager', branch_ids: [7] };
const RSO = { role: 'user', account_type: 'employee', sub: 32, emp_code: '77', full_name: 'Synthetic RSO', branch_ids: [7] };
const key = (label) => `w1002-${label}-${'x'.repeat(16)}`.slice(0, 60);
const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row?.[field]]));

const withQueries = async (query, work) => {
    const original = pool.query;
    const originalConnect = pool.connect;
    pool.query = query;
    pool.connect = async () => { throw new Error('No transaction expected'); };
    try { return await work(); } finally { pool.query = original; pool.connect = originalConnect; }
};
const fakeResponse = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const quietly = async (work) => {
    const { warn, error, log } = console;
    console.warn = () => {}; console.error = () => {}; console.log = () => {};
    try { return await work(); } finally { console.warn = warn; console.error = error; console.log = log; }
};

/* ─── Offline contracts ─────────────────────────────────────────────── */

test('policy (OQ-05, owner decision 19-Sep-2026): only super_admin and admin review, link or unlink; every other role is refused before any query', async () => {
    assert.deepEqual([...LINK_OVERRIDE_ROLES], ['super_admin', 'admin']);
    assert.ok(Object.isFrozen(LINK_OVERRIDE_ROLES));
    assert.deepEqual(pick(LINK_POLICY, ['provisional', 'second_approver', 'merges', 'same_showroom_only']),
        { provisional: false, second_approver: false, merges: 'never', same_showroom_only: true }, 'U207: confirmed, no longer provisional');
    const body = { entityType: 'bill', entityKey: '2025/7/1949', action: 'link', customerId: '7/0012', reason: 'Checked', requestKey: key('policy') };
    await withQueries(() => { throw new Error('Unauthorized database read'); }, async () => {
        for (const user of [BRANCH_MANAGER, RSO, { role: 'manager', branch_ids: [7] }, { role: 'floor_manager' }, { role: 'inventory' }, { role: 'vendor' }, undefined]) {
            const label = JSON.stringify(user);
            assert.equal(canManageLinks(user), false, label);
            await assert.rejects(linkReview({ user }), { status: 403 }, label);
            await assert.rejects(linkHistory({ user, type: 'bill', key: '2025/7/1949' }), { status: 403 }, label);
            await assert.rejects(changeLink({ user, ...body }), { status: 403 }, label);
            await assert.rejects(changeLink({ user, entityType: 'nonsense' }), { status: 403 }, `${label}: refused before input validation`);
        }
        const res = fakeResponse();
        await postCustomerLink({ user: BRANCH_MANAGER, body }, res);
        assert.equal(res.statusCode, 403);
        assert.equal(res.body.code, 'link_forbidden');
        const review = fakeResponse();
        await getCustomerLinkReview({ user: RSO, query: {} }, review);
        assert.equal(review.statusCode, 403);
    });
    for (const user of [OWNER, ADMIN]) assert.equal(canManageLinks(user), true, user.role);
});

test('routes: link review, history and the link write admit exactly super_admin and admin', () => {
    const probe = (handle, role) => {
        let passed = false;
        let status = null;
        const res = { status(code) { status = code; return res; }, json() { return res; } };
        handle({ user: role ? { role } : undefined }, res, () => { passed = true; });
        return passed && status === null;
    };
    const roles = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor', null];
    for (const [path, method] of [['/customers/link-review', 'get'], ['/customers/link-history', 'get'], ['/customers/links', 'post']]) {
        const layer = crmRouter.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
        assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
        const guards = layer.route.stack.slice(0, -1).map((entry) => entry.handle);
        assert.ok(guards.length >= 1, `${path} has a role guard`);
        const admitted = roles.filter((role) => guards.every((handle) => probe(handle, role)));
        assert.deepEqual(admitted, ['super_admin', 'admin'], path);
    }
});

test('input: every unsupported type, key, action, customer, reason or request key is a 400 before any query', async () => {
    const valid = { entityType: 'bill', entityKey: '2025/7/A/12', action: 'link', customerId: '7/0012', reason: ' Checked with the showroom ', requestKey: key('input') };
    assert.deepEqual(parseLinkChange(valid), {
        entityType: 'bill', entityKey: '2025/7/A/12', action: 'link', customerKey: '7/0012', reason: 'Checked with the showroom', requestKey: valid.requestKey,
    });
    assert.equal(parseLinkChange({ ...valid, action: 'unlink', customerId: undefined }).customerKey, null);
    const invalid = [
        [{ entityType: 'customer' }, 'entityType'], [{ entityType: ['bill'] }, 'entityType'], [{ entityKey: '1949' }, 'entityKey'],
        [{ entityKey: ' 2025/7/1949' }, 'entityKey'], [{ entityKey: `2025/7/${'9'.repeat(300)}` }, 'entityKey'], [{ entityKey: '2025/0/1949' }, 'entityKey'],
        [{ action: 'merge' }, 'action'], [{ action: undefined }, 'action'], [{ customerId: '0012' }, 'customerId'], [{ customerId: undefined }, 'customerId'],
        [{ action: 'unlink', customerId: '7/0012' }, 'customerId'], [{ reason: '   ' }, 'reason'], [{ reason: 'x'.repeat(1001) }, 'reason'],
        [{ reason: ['a'] }, 'reason'], [{ requestKey: 'short' }, 'requestKey'], [{ requestKey: 'has space in it 12345' }, 'requestKey'],
    ];
    await withQueries(() => { throw new Error('Invalid input reached the database'); }, async () => {
        for (const [patch, field] of invalid) {
            await assert.rejects(changeLink({ user: ADMIN, ...valid, ...patch }), { status: 400, field }, JSON.stringify(patch));
        }
        await assert.rejects(changeLink({ user: { role: 'admin' }, ...valid }), { status: 401 }, 'a role without an account is not an actor');
        for (const input of [{ type: 'customer' }, { state: 'closed' }, { reason: 'sales_only' }, { type: 'kitty_account', reason: 'ambiguous' },
            { branchIds: '7,x' }, { branchIds: '0' }, { q: ['1949'] }]) {
            await assert.rejects(linkReview({ user: OWNER, ...input }), { status: 400 }, JSON.stringify(input));
        }
        await assert.rejects(linkHistory({ user: OWNER, type: 'bill', key: 'not-a-bill' }), { status: 400 });
        await assert.rejects(linkHistory({ user: OWNER, type: 'kitty_account', key: '' }), { status: 400 });
        const res = fakeResponse();
        await getCustomerLinkHistory({ user: OWNER, query: { type: 'receipt', key: 'x' } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.field, 'type');
    });
    assert.deepEqual(parseReviewFilters({}), { type: 'bill', state: 'open', reason: 'all', branchIds: [], q: '' });
    assert.deepEqual(parseReviewFilters({ type: 'kitty_account', state: 'all', branchIds: '8,7,8', q: ' 00051 ' }),
        { type: 'kitty_account', state: 'all', reason: 'all', branchIds: [8, 7], q: '00051' });
});

test('migration: registered after the customer master and workflows, schema-qualified and re-runnable', async () => {
    const migrate = await fs.readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const order = (name) => migrate.indexOf(`'${name}'`);
    assert.ok(order('migrations/2026_09_21_customer_link_overrides.sql') > order('crm-schema.sql'));
    assert.ok(order('migrations/2026_09_21_customer_link_overrides.sql') > order('migrations/2026_09_13_customer_workflows.sql'));
    assert.ok(order('migrations/2026_09_21_customer_link_overrides.sql') < order('migrations/2026_08_19_branch_roster.sql'));
    const sql = await fs.readFile(new URL('../db/migrations/2026_09_21_customer_link_overrides.sql', import.meta.url), 'utf8');
    const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const statement of code.match(/CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\b[^;]*/gi)) assert.match(statement, /IF NOT EXISTS/i, statement.slice(0, 60));
    for (const statement of code.match(/CREATE\s+(OR\s+REPLACE\s+)?(VIEW|FUNCTION)\b[^(]*/gi)) assert.match(statement, /OR REPLACE/i, statement.slice(0, 60));
    for (const [, name] of code.matchAll(/ADD CONSTRAINT (\w+)/g)) assert.match(code, new RegExp(`DROP CONSTRAINT IF EXISTS ${name}\\b`), name);
    for (const [, name] of code.matchAll(/CREATE TRIGGER (\w+)/g)) assert.match(code, new RegExp(`DROP TRIGGER IF EXISTS ${name}\\b`), name);
    const relations = [/CREATE TABLE IF NOT EXISTS ([\w.]+)/g, /CREATE OR REPLACE (?:VIEW|FUNCTION) ([\w.]+)/g, /ALTER TABLE ([\w.]+)/g,
        /REFERENCES ([\w.]+)/g, /INDEX IF NOT EXISTS \w+\s+ON ([\w.]+)/g, /TRIGGER IF EXISTS \w+ ON ([\w.]+)/g, /BEFORE [A-Z ]+? ON ([\w.]+)/g,
        /(?<!DISTINCT )(?:FROM|JOIN) ([\w.]+)/g, /COMMENT ON (?:TABLE|VIEW) ([\w.]+)/g, /EXECUTE FUNCTION ([\w.]+)/g]
        .flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]));
    assert.ok(relations.length >= 20, 'every DDL target was inspected');
    /* Premise updated 21-Sep-2026 with the re-runnability repair: the file's
       entity_type CHECK is now re-added only when a later migration has not
       already widened it, and deciding that needs one READ of the system
       catalog. Every relation must still be fully schema-qualified; the only
       new allowance is pg_catalog, which is read-only and never a DDL target. */
    for (const relation of relations) assert.match(relation, /^(crm|pg_catalog)\.[a-z_]+$/, `${relation} is schema-qualified`);
    assert.match(code, /pg_catalog\.pg_constraint/, 'the guard reads the catalog by its schema-qualified name');
});

test('readers: missing override storage reruns once on source links and is remembered; other errors propagate', async () => {
    resetLinkOverrideCache();
    let clock = 1_000;
    const now = () => clock;
    const seen = [];
    const missing = Object.assign(new Error('relation "crm.v_customer_link_current" does not exist'), { code: '42P01' });
    const first = await quietly(() => withLinkOverrides(async (present) => {
        seen.push(present);
        if (present) throw missing;
        return 'source links';
    }, { now }));
    assert.deepEqual(first, { value: 'source links', linkOverrides: false });
    assert.deepEqual(seen, [true, false]);
    seen.length = 0;
    const cached = await withLinkOverrides(async (present) => { seen.push(present); return 'cached'; }, { now });
    assert.deepEqual(cached, { value: 'cached', linkOverrides: false });
    assert.deepEqual(seen, [false], 'no failing statement while the absence is remembered');
    clock += 11 * 60_000;
    assert.equal((await withLinkOverrides(async (present) => present, { now })).linkOverrides, true, 'rechecked after ten minutes');
    await assert.rejects(withLinkOverrides(async () => { throw Object.assign(new Error('relation "crm.other" does not exist'), { code: '42P01' }); }, { now }),
        { code: '42P01' });
    resetLinkOverrideCache();
});

test('customer-level do not contact (W9-02, U203): both audit whitelists name it, so it is enabled; bad input is a 400 before any query', async () => {
    await withQueries(() => { throw new Error('No query before input and readiness checks'); }, async () => {
        await assert.rejects(changeCustomerContactRestriction({ user: { role: 'inventory' }, customerId: '7/0012', next: 'do_not_contact', reason: 'x' }), { status: 403 });
        await assert.rejects(changeCustomerContactRestriction({ user: ADMIN, customerId: '7/0012', next: 'unknown', reason: 'x' }), { status: 400, field: 'next' });
        await assert.rejects(changeCustomerContactRestriction({ user: ADMIN, customerId: '7/0012', next: 'do_not_contact', reason: ' ' }), { status: 400, field: 'reason' });
        await assert.rejects(changeCustomerContactRestriction({ user: ADMIN, customerId: '7/0012', next: 'do_not_contact', reason: 'x'.repeat(1001) }),
            { status: 400, field: 'reason' }, 'the audit row holds at most 1000 characters');
        /* U203: the source and the audited entity type are whitelisted, so the
           endpoint is on; the enabled path is proven on PostgreSQL below. */
        assert.ok(CONTACT_RESTRICTION_SOURCES.includes('customer_profile'));
        assert.ok(ENTITY_TYPES.includes('customer_contact_restriction'));
        assert.equal(customerContactRestrictionReady(), true);
    });
});

test('a record without a mapped showroom is refused in its own words (bill or Kitty account); nothing is written', async () => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    try {
        pool.query = async () => { throw new Error('No pooled query expected'); };
        for (const [entityType, entityKey, wording] of [
            ['bill', '2025/7/1949', /^This bill has no mapped showroom/],
            ['kitty_account', '7/0555/G9/00091/2025-01-01', /^This Kitty account has no mapped showroom/],
        ]) {
            const statements = [];
            pool.connect = async () => ({
                query: async (sql) => {
                    statements.push(sql);
                    if (/FROM payments\.v_bill_net b|FROM kitty\.scheme_customer_accounts k/.test(sql)) {
                        return { rows: [{ entity_key: entityKey, branch_id: null, branch_code: null, direct_customer_id: null }] };
                    }
                    return { rows: [] };
                },
                release: () => {},
            });
            await assert.rejects(changeLink({ user: ADMIN, entityType, entityKey, action: 'link', customerId: '7/0012', reason: 'Checked',
                requestKey: key(`no-showroom-${entityType}`) }),
            (error) => error.status === 409 && error.errorCode === 'record_without_showroom' && wording.test(error.message), entityType);
            assert.equal(statements.some((sql) => /INSERT INTO/.test(sql)), false, `${entityType}: nothing written`);
            assert.equal(statements.at(-1), 'ROLLBACK');
        }
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
});

test('profile summary basis (U202): current manual links when the storage exists, source links only without it; a failed count never fails the profile', async () => {
    resetLinkOverrideCache();
    const missing = Object.assign(new Error('relation "crm.v_customer_link_current" does not exist'), { code: '42P01' });
    await quietly(() => withQueries(async () => { throw missing; }, async () => {
        const absent = await profileSummaryLinkBasis('7/0012');
        assert.deepEqual(pick(absent, ['basis', 'link_overrides', 'corrections']),
            { basis: 'source_links_only', link_overrides: 'storage_not_configured', corrections: null });
        assert.match(absent.note, /source links only/);
    }));
    resetLinkOverrideCache();
    await quietly(() => withQueries(async () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); }, async () => {
        /* Only the corrections count failed: the profile itself still applies the links. */
        assert.deepEqual(pick(await profileSummaryLinkBasis('7/0012'), ['basis', 'link_overrides', 'corrections']),
            { basis: 'source_links_then_current_manual_overrides', link_overrides: 'unavailable', corrections: null });
    }));
    await quietly(() => withQueries(async () => ({ rows: [{ bills_added: 1, bills_removed: 0, kitty_accounts_added: 0, kitty_accounts_removed: 0 }] }), async () => {
        const present = await profileSummaryLinkBasis('7/0012');
        assert.deepEqual(pick(present, ['basis', 'link_overrides', 'corrections']), { basis: 'source_links_then_current_manual_overrides', link_overrides: 'ok',
            corrections: { bills_added: 1, bills_removed: 0, kitty_accounts_added: 0, kitty_accounts_removed: 0 } });
        assert.match(present.note, /includes manual link corrections/);
    }));
    resetLinkOverrideCache();
});

/* ─── PostgreSQL ────────────────────────────────────────────────────── */

// Guard: an empty loopback sunaar_links_test_* database named by LINK_OVERRIDES_TEST_URL.
const disposable = await requireDisposableUrl('LINK_OVERRIDES_TEST_URL', /^sunaar_links_test_[a-z0-9_]+$/);
const sqlFile = async (relative) => fs.readFile(new URL(relative, import.meta.url), 'utf8');

const SEED_SQL = `
    INSERT INTO core.branches (id, code, name, is_active) VALUES
        (7, 'CHK', 'Synthetic showroom seven', TRUE),
        (8, 'DLK', 'Synthetic showroom eight', TRUE),
        (12, 'CLS', 'Synthetic closed showroom', FALSE);
    UPDATE core.branches SET opened_on = '2022-04-01';
    INSERT INTO crm.customers (branch_id, cust_id, name, mobile, rso_name, rso_emp_code, created_date) VALUES
        (7, '0012', 'Asha Synthetic', '9000000001', 'Synthetic RSO', 77, '2024-04-02'),
        /* FIXTURE CORRECTED 21-Sep-2026, openly: 7/12 used to carry the SAME
           mobile as 7/0012. Since OB-23 (owner decision 20-Sep-2026, batch 12)
           that makes them ONE PERSON and Customer 360 totals them together -
           which would leave this suite, whose whole subject is the per-RECORD
           bill and Kitty link overrides, reading one merged list for two
           records and asserting nothing about overrides at all. They get
           their own numbers here so the subject stays testable. The identity
           rollup itself is proved, on this same production DDL, in
           backend/test/crmCustomer.postgres.test.js ("OB-23: Customer 360
           totals cover the linked identity..."), which keeps the shared
           mobile deliberately. No assertion in this file is relaxed. */
        (7, '12', 'Asha Synthetic', '9000000002', 'Synthetic RSO', 77, '2024-04-02'),
        (7, '99', 'Ravi Synthetic', '9000000099', 'Other RSO', 88, '2024-04-03'),
        (8, '0012', 'Delhi Synthetic', '9000000081', 'Delhi RSO', 66, '2024-04-04'),
        (12, '0040', 'Closed Synthetic', '9000000040', 'Closed RSO', 44, '2023-04-04');
    INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category, rsoname) VALUES
        ('2025-05-10', 'CHK', '1001', 'T-A', 1, 10000, 7, 'diamond-jewellery', 'Synthetic RSO-77'),   -- direct to 7/0012
        ('2025-10-01', 'CHK', '1949', 'T-X', 1, 1500, 7, 'gold-plain', 'Synthetic RSO-77'),           -- ambiguous: 0012 and 99
        ('2025-11-01', 'CHK', '1006', 'T-F', 1, 800, 7, 'gold-plain', 'Synthetic RSO-77'),            -- blank customer ID
        ('2025-11-05', 'CHK', '1007', 'T-G', 1, 900, 7, 'gold-plain', 'Synthetic RSO-77'),            -- customer ID not in master
        ('2025-10-02', 'DLK', '1949', 'T-Y', 1, 2500, 8, 'gold-plain', 'Delhi RSO-66'),               -- direct to 8/0012
        ('2025-09-09', 'CLS', '4001', 'T-C', 1, 300, 12, 'gold-plain', 'Closed RSO-44');              -- closed showroom, ambiguous
    INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, customer_id, cut_name, rso_name, invoice_amt, cash, _branch_id) VALUES
        ('2025-05-10', 'CHK', '1001', 'D-A', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 10000, 10000, 7),
        ('2025-10-01', 'CHK', '1949', 'D-X1', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 1000, 1000, 7),
        ('2025-10-01', 'CHK', '1949', 'D-X2', '99', 'Ravi Synthetic', 'Synthetic RSO-77', 500, 500, 7),
        ('2025-11-01', 'CHK', '1006', 'D-F', '', 'Walk-in synthetic', 'Synthetic RSO-77', 800, 800, 7),
        ('2025-11-05', 'CHK', '1007', 'D-G', '555', 'Unknown synthetic', 'Synthetic RSO-77', 900, 900, 7),
        ('2025-10-02', 'DLK', '1949', 'D-Y', '0012', 'Delhi Synthetic', 'Delhi RSO-66', 2500, 2500, 8),
        ('2025-09-09', 'CLS', '4001', 'D-C1', '0040', 'Closed Synthetic', 'Closed RSO-44', 100, 100, 12),
        ('2025-09-09', 'CLS', '4001', 'D-C2', '0041', 'Closed other', 'Closed RSO-44', 200, 200, 12);
    INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, customer_name, mobile_number,
            scheme_group_id, scheme_account_no, enrollment_date, seen_now, is_actionable, group_status) VALUES
        ('7/0012/G1/00051/2024-05-01', 7, 'CHK', '0012', 'Asha Synthetic', '9000000001', 'G1', '00051', '2024-05-01', TRUE, TRUE, 'Active'),
        ('7/0555/G9/00091/2025-01-01', 7, 'CHK', '0555', 'Kitty only synthetic', '9000000555', 'G9', '00091', '2025-01-01', TRUE, TRUE, 'Active'),
        ('12/0077/G4/00041/2024-01-01', 12, 'CLS', '0077', 'Closed Kitty synthetic', NULL, 'G4', '00041', '2024-01-01', TRUE, FALSE, 'Active');`;

const SOURCE_CHECKSUMS_SQL = `SELECT
    (SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM payments.collections t) AS collections,
    (SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM sales.transactions t) AS sales,
    (SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM kitty.scheme_customer_accounts t) AS kitty,
    (SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM crm.customers t) AS customers,
    (SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM payments.v_bill_net t) AS bill_net`;

test('disposable PostgreSQL: audited link and unlink of bills and Kitty accounts, applied after source links, source rows untouched', {
    skip: disposable.skip,
    timeout: 300000,
}, async (t) => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalLog = console.log;
    try {
        console.log = () => {};
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA collections; CREATE SCHEMA audit;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
                city TEXT, state VARCHAR(80), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_snapshots (_branch_id INTEGER, snapshot_date DATE);
            CREATE TABLE collections.daily_performance (_branch_id INTEGER, collection_date DATE);`);
        // Production DDL in migrate.js order; the roster view has NO is_active filter.
        for (const file of ['../db/sales-schema.sql', '../db/payments-schema.sql', '../db/payments-views.sql', '../db/crm-schema.sql',
            '../db/migrations/2026_09_13_customer_workflows.sql', '../db/migrations/2026_09_21_customer_link_overrides.sql',
            '../db/kitty-schema.sql', '../db/migrations/2026_08_19_branch_roster.sql',
            // U203: the customer-level do-not-contact change is audited here.
            '../db/migrations/2026_09_20_entity_change_events.sql']) {
            await db.query(await sqlFile(file));
        }
        await db.query(`CREATE TABLE sales.transactions_fixture PARTITION OF sales.transactions DEFAULT;
            CREATE TABLE payments.collections_fixture PARTITION OF payments.collections DEFAULT;`);
        await db.query(SEED_SQL);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        await refreshAnalyticsCache({ force: true });
        resetLinkOverrideCache();
        const before = (await db.query(SOURCE_CHECKSUMS_SQL)).rows[0];
        const events = async () => Number((await db.query('SELECT COUNT(*)::int AS n FROM crm.customer_link_overrides')).rows[0].n);
        const customerRow = async (uniqueCustomerId) => (await directory({ user: OWNER, q: uniqueCustomerId.split('/')[1], branchIds: uniqueCustomerId.split('/')[0] }))
            .rows.find((row) => row.unique_customer_id === uniqueCustomerId);
        const billsOf = async (uniqueCustomerId) => relatedRecords({ user: OWNER, uniqueCustomerId, section: 'bills' });
        /* U202 readers: the profile summary and the showroom-7 Customer MIS since FY 2025. */
        const profileOf = (uniqueCustomerId) => customerProfile({ user: OWNER, uniqueCustomerId });
        const MIS_SCOPE = { user: OWNER, from: '2025-04-01', to: todayIST(), branchIds: '7' };
        const misSummary = async () => {
            const mis = await customerMis(MIS_SCOPE);
            const { summary } = mis;
            const money = (value) => Math.round(Number(value ?? 0) * 100);
            assert.equal(money(summary.new_net) + money(summary.existing_net) + money(summary.unknown_linked_net) + money(summary.unlinked_net),
                money(summary.net_amount), 'new + existing + unknown linked + unlinked = net');
            assert.equal(mis.coverage.link_overrides, 'ok');
            assert.equal(mis.coverage.link_basis, 'source_links_then_current_manual_overrides');
            return pick(summary, ['eligible_bills', 'unlinked_bills', 'ambiguous_bills', 'manually_linked_bills', 'manually_unlinked_bills', 'net_amount', 'unlinked_net']);
        };
        const misRow = async (uniqueCustomerId) => (await customerMis({ ...MIS_SCOPE, q: uniqueCustomerId.split('/')[1] }))
            .rows.find((row) => row.unique_customer_id === uniqueCustomerId);

        await t.test('migration re-applies as a no-op; table, view, triggers and CHECKs exist', async () => {
            // An earlier draft ordered events by created_at (NOW(), taken before the record lock). Re-applying replaces it.
            await db.query(`DROP INDEX crm.idx_customer_link_overrides_entity_order;
                CREATE INDEX idx_customer_link_overrides_entity ON crm.customer_link_overrides (entity_type, entity_key, created_at DESC, id DESC);
                ALTER TABLE crm.customer_link_overrides ALTER COLUMN created_at SET DEFAULT NOW();`);
            await db.query(await sqlFile('../db/migrations/2026_09_21_customer_link_overrides.sql'));
            await db.query(await sqlFile('../db/migrations/2026_09_21_customer_link_overrides.sql'));
            const indexes = (await db.query(`SELECT indexname, indexdef FROM pg_indexes
                 WHERE schemaname = 'crm' AND tablename = 'customer_link_overrides' ORDER BY indexname`)).rows;
            assert.deepEqual(indexes.map((row) => row.indexname), ['customer_link_overrides_pkey', 'idx_customer_link_overrides_customer',
                'idx_customer_link_overrides_entity_order', 'idx_customer_link_overrides_previous', 'ux_customer_link_overrides_request']);
            assert.match(indexes.find((row) => row.indexname === 'idx_customer_link_overrides_entity_order').indexdef, /\(entity_type, entity_key, id DESC\)$/);
            const createdDefault = (await db.query(`SELECT column_default FROM information_schema.columns
                 WHERE table_schema = 'crm' AND table_name = 'customer_link_overrides' AND column_name = 'created_at'`)).rows[0].column_default;
            assert.equal(createdDefault, 'clock_timestamp()');
            const viewSql = (await db.query("SELECT pg_get_viewdef('crm.v_customer_link_current'::regclass) AS sql")).rows[0].sql;
            assert.match(viewSql, /ORDER BY o\.entity_type, o\.entity_key, o\.id DESC/, 'the current event is the highest id (lock order)');
            assert.doesNotMatch(viewSql, /created_at DESC/);
            const objects = (await db.query(`SELECT
                to_regclass('crm.customer_link_overrides') IS NOT NULL AS tbl, to_regclass('crm.v_customer_link_current') IS NOT NULL AS view,
                (SELECT COUNT(*)::int FROM pg_trigger WHERE tgrelid = 'crm.customer_link_overrides'::regclass AND NOT tgisinternal) AS triggers,
                (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid = 'crm.customer_link_overrides'::regclass AND contype = 'c') AS checks`)).rows[0];
            assert.deepEqual(objects, { tbl: true, view: true, triggers: 2, checks: 9 });
            assert.equal(await events(), 0);
            await assert.rejects(db.query(`INSERT INTO crm.customer_link_overrides (entity_type, entity_key, action, customer_id, previous_link_method, reason,
                actor_type, actor_id, request_key, request_fingerprint, result)
                VALUES ('bill', '2025/7/1949', 'link', NULL, 'none', 'x', 'admin', 2, '${key('check')}', '${'a'.repeat(64)}', '{}')`), { code: '23514' },
            'a link must name a customer');
        });

        await t.test('review queue: ambiguous, blank and unknown bills of active showrooms with candidate customer IDs', async () => {
            const open = await linkReview({ user: ADMIN });
            assert.deepEqual(open.rows.map((row) => [row.entity_key, row.reason]), [
                ['2025/7/1007', 'customer_not_in_master'], ['2025/7/1006', 'blank_customer'], ['2025/7/1949', 'ambiguous'],
            ], 'newest bill first; the closed showroom and directly linked bills are not listed');
            assert.deepEqual(open.summary.open, { ambiguous: 1, blank_customer: 1, customer_not_in_master: 1 });
            assert.equal(open.summary.resolved_total, 0);
            assert.equal(open.total, 3);
            assert.equal(open.perPage, PAGINATION_PAGE_SIZE);
            const ambiguous = open.rows.find((row) => row.entity_key === '2025/7/1949');
            assert.deepEqual(ambiguous.candidates.map((row) => pick(row, ['unique_customer_id', 'customer_id', 'customer_name', 'in_master', 'documents'])), [
                { unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Asha Synthetic', in_master: true, documents: 1 },
                { unique_customer_id: '7/99', customer_id: '99', customer_name: 'Ravi Synthetic', in_master: true, documents: 1 },
            ]);
            assert.deepEqual(ambiguous.current, { link_method: 'none', customer: null });
            assert.equal(ambiguous.net_amt, '1500.00');
            assert.deepEqual(open.rows.find((row) => row.entity_key === '2025/7/1007').candidates.map((row) => [row.unique_customer_id, row.in_master]), [['7/555', false]]);
            assert.deepEqual(open.rows.find((row) => row.entity_key === '2025/7/1006').candidates, []);
            assert.deepEqual((await linkReview({ user: ADMIN, reason: 'ambiguous' })).rows.map((row) => row.entity_key), ['2025/7/1949']);
            assert.deepEqual((await linkReview({ user: ADMIN, q: '1949' })).rows.map((row) => row.entity_key), ['2025/7/1949']);
            assert.equal((await linkReview({ user: ADMIN, branchIds: '8' })).total, 0);
            await assert.rejects(linkReview({ user: ADMIN, branchIds: '12' }), { status: 400 }, 'a closed showroom is not a review filter');
            const kitty = await linkReview({ user: OWNER, type: 'kitty_account' });
            assert.deepEqual(kitty.rows.map((row) => [row.entity_key, row.reason, row.source_customer.unique_customer_id]), [
                ['7/0555/G9/00091/2025-01-01', 'customer_not_in_master', '7/0555'],
            ]);
            assert.equal(kitty.rows[0].source_customer.mobile, '9000000555', 'admins see full contacts');
        });

        let linked;
        await t.test('linking an ambiguous bill adds it to the profile, directory and bill detail with exactly one event', async () => {
            /* U202: before the link the ambiguous bill counts for nobody in every summary. */
            const beforeProfile = await profileOf('7/0012');
            assert.deepEqual(pick(beforeProfile.lifetime, ['total_bills', 'lifetime_net']), { total_bills: 1, lifetime_net: '10000.00' });
            assert.deepEqual(pick(beforeProfile.purchase_history, ['eligible_bill_count', 'eligible_net']), { eligible_bill_count: 1, eligible_net: '10000.00' });
            assert.deepEqual(beforeProfile.category_mix.map((row) => row.cat), ['diamond-jewellery']);
            assert.deepEqual(await misSummary(), {
                eligible_bills: 4, unlinked_bills: 2, ambiguous_bills: 1, manually_linked_bills: 0, manually_unlinked_bills: 0,
                net_amount: '13200.00', unlinked_net: '3200.00',
            });
            assert.equal((await customerRow('7/0012')).bill_count, 1);
            assert.equal((await billsOf('7/0012')).total, 1);
            await assert.rejects(customerBill({ user: OWNER, uniqueCustomerId: '7/0012', billId: '2025/7/1949' }), { status: 404 });

            linked = await changeLink({ user: ADMIN, entityType: 'bill', entityKey: '2025/7/1949', action: 'link', customerId: '7/0012',
                reason: 'Customer confirmed the purchase; the second ID was the spouse paying.', requestKey: key('link-1949') });
            assert.equal(linked.replayed, false);
            assert.deepEqual(pick(linked, ['entity_type', 'entity_key', 'action', 'link_method', 'unique_customer_id', 'previous']), {
                entity_type: 'bill', entity_key: '2025/7/1949', action: 'link', link_method: 'manual', unique_customer_id: '7/0012',
                previous: { link_method: 'none', unique_customer_id: null },
            });
            assert.match(linked.event.id, /^\d+$/);
            assert.equal(await events(), 1, 'one appended event');
            const stored = (await db.query('SELECT * FROM crm.customer_link_overrides')).rows[0];
            assert.deepEqual(pick(stored, ['entity_type', 'entity_key', 'action', 'previous_customer_id', 'previous_link_method', 'actor_type', 'actor_name', 'actor_role']), {
                entity_type: 'bill', entity_key: '2025/7/1949', action: 'link', previous_customer_id: null, previous_link_method: 'none',
                actor_type: 'admin', actor_name: 'Synthetic admin', actor_role: 'admin',
            });
            assert.equal(stored.actor_id, 2);

            const asha = await customerRow('7/0012');
            assert.equal(asha.bill_count, 2);
            assert.equal(asha.manual_bill_count, 1);
            assert.equal(asha.gross_value, '11500.00');
            /* U202: the profile summary, the directory's eligible figures and the MIS count the manual link. */
            assert.deepEqual(pick(asha, ['eligible_bill_count', 'eligible_net']), { eligible_bill_count: 2, eligible_net: '11500.00' });
            const afterProfile = await profileOf('7/0012');
            assert.deepEqual(pick(afterProfile.lifetime, ['total_bills', 'lifetime_net']), { total_bills: 2, lifetime_net: '11500.00' });
            assert.deepEqual(pick(afterProfile.purchase_history, ['eligible_bill_count', 'eligible_net', 'last_qualifying_bill_id']),
                { eligible_bill_count: 2, eligible_net: '11500.00', last_qualifying_bill_id: '2025/7/1949' });
            assert.deepEqual(afterProfile.category_mix.map((row) => row.cat).sort(), ['diamond-jewellery', 'gold-plain']);
            assert.equal(afterProfile.summary.bills.sale_bills_total, 2);
            assert.equal(afterProfile.summary.bills.link_basis, 'source_links_then_current_manual_overrides');
            assert.equal((await profileOf('7/99')).lifetime.total_bills, 0, 'the other ID on the documents gains nothing in the summary');
            assert.deepEqual(await misSummary(), {
                eligible_bills: 4, unlinked_bills: 2, ambiguous_bills: 0, manually_linked_bills: 1, manually_unlinked_bills: 0,
                net_amount: '13200.00', unlinked_net: '1700.00',
            });
            assert.deepEqual(pick(await misRow('7/0012'), ['period_bill_count', 'period_net']), { period_bill_count: 2, period_net: '11500.00' });
            assert.equal((await customerRow('7/99')).bill_count, 0, 'the other ID on the documents gains nothing');
            const bills = await billsOf('7/0012');
            assert.equal(bills.link_overrides, 'ok');
            assert.deepEqual(bills.rows.map((row) => [row.unique_bill_id, row.link_method]), [['2025/7/1949', 'manual'], ['2025/7/1001', 'direct']]);
            const manual = bills.rows[0];
            assert.deepEqual(pick(manual, ['net_amt', 'linked_by_name', 'link_reason']), {
                net_amt: '1500.00', linked_by_name: 'Synthetic admin', link_reason: 'Customer confirmed the purchase; the second ID was the spouse paying.',
            });
            const detail = await customerBill({ user: OWNER, uniqueCustomerId: '7/0012', billId: '2025/7/1949' });
            assert.equal(detail.link.method, 'manual');
            assert.equal(detail.link_overrides, 'ok');
            assert.deepEqual(detail.items.map((line) => line.tagid), ['T-X']);
            assert.deepEqual(detail.documents.map((document) => document.doc_id), ['D-X1', 'D-X2']);
            await assert.rejects(customerBill({ user: OWNER, uniqueCustomerId: '7/99', billId: '2025/7/1949' }), { status: 404 });

            const search = await directory({ user: OWNER, q: '1949' });
            assert.deepEqual(search.rows.map((row) => row.unique_customer_id).sort(), ['7/0012', '8/0012']);
            const matched = search.rows.find((row) => row.unique_customer_id === '7/0012').matched_bills;
            assert.deepEqual(matched.map((bill) => [bill.unique_bill_id, bill.link_method]), [['2025/7/1949', 'manual']]);
            assert.deepEqual(search.unlinked_bill_matches.bills, [], 'a manually linked bill is no longer reported as unlinked');
            assert.equal(search.link_overrides, 'ok');
            assert.equal(search.link_review_available, true);
            const sorted = await directory({ user: OWNER, sort: 'bills' });
            assert.equal(sorted.rows[0].unique_customer_id, '7/0012', 'the linked-bill sort counts the manual link');

            const review = await linkReview({ user: ADMIN, state: 'resolved' });
            assert.deepEqual(review.rows.map((row) => [row.entity_key, row.current.link_method, row.current.customer?.unique_customer_id]), [
                ['2025/7/1949', 'manual', '7/0012'],
            ]);
            assert.equal(review.rows[0].override.reason, 'Customer confirmed the purchase; the second ID was the spouse paying.');
            assert.equal((await linkReview({ user: ADMIN })).total, 2, 'no longer open');
        });

        await t.test('the same requestKey replays the same result; a different payload with that key is 409; an unchanged link is 409', async () => {
            const body = { entityType: 'bill', entityKey: '2025/7/1949', action: 'link', customerId: '7/0012',
                reason: 'Customer confirmed the purchase; the second ID was the spouse paying.', requestKey: key('link-1949') };
            const replay = await changeLink({ user: ADMIN, ...body });
            assert.equal(replay.replayed, true);
            const { replayed: _a, ...first } = linked;
            const { replayed: _b, ...again } = replay;
            assert.deepEqual(again, first);
            assert.equal(await events(), 1);
            const res = fakeResponse();
            await postCustomerLink({ user: ADMIN, body }, res);
            assert.equal(res.statusCode, 200, 'a replay answers 200');
            await assert.rejects(changeLink({ user: ADMIN, ...body, reason: 'A different reason' }), { status: 409, errorCode: 'request_key_reused' });
            await assert.rejects(changeLink({ user: OWNER, ...body }), { status: 409, errorCode: 'request_key_reused' }, 'another actor with the key');
            const conflict = fakeResponse();
            await postCustomerLink({ user: ADMIN, body: { ...body, customerId: '7/99' } }, conflict);
            assert.equal(conflict.statusCode, 409);
            assert.equal(conflict.body.code, 'request_key_reused');
            await assert.rejects(changeLink({ user: ADMIN, ...body, requestKey: key('link-1949-again') }), { status: 409, errorCode: 'link_unchanged' });
            await assert.rejects(changeLink({ user: ADMIN, ...body, customerId: '8/0012', requestKey: key('other-showroom') }),
                { status: 409, errorCode: 'customer_other_showroom' });
            await assert.rejects(changeLink({ user: ADMIN, ...body, customerId: '7/4040', requestKey: key('no-customer') }),
                { status: 404, errorCode: 'customer_not_found' });
            await assert.rejects(changeLink({ user: ADMIN, ...body, entityKey: '2025/7/5555', requestKey: key('no-bill') }),
                { status: 404, errorCode: 'record_not_found' });
            assert.equal(await events(), 1, 'refused changes write nothing');
        });

        await t.test('unlinking removes the bill from counts; the history keeps both rows, newest first', async () => {
            const res = fakeResponse();
            await postCustomerLink({ user: OWNER, body: { entityType: 'bill', entityKey: '2025/7/1949', action: 'unlink',
                reason: 'Showroom now says the spouse is the buyer; hold until confirmed.', requestKey: key('unlink-1949') } }, res);
            assert.equal(res.statusCode, 201);
            assert.deepEqual(pick(res.body, ['action', 'link_method', 'unique_customer_id', 'previous']), {
                action: 'unlink', link_method: 'unlinked', unique_customer_id: null, previous: { link_method: 'manual', unique_customer_id: '7/0012' },
            });
            assert.equal(await events(), 2);
            assert.equal((await customerRow('7/0012')).bill_count, 1);
            assert.deepEqual((await billsOf('7/0012')).rows.map((row) => row.unique_bill_id), ['2025/7/1001']);
            /* U202: the unlinked bill leaves every summary again; it counts for nobody (unlinked, not ambiguous). */
            const unlinkedProfile = await profileOf('7/0012');
            assert.deepEqual(pick(unlinkedProfile.lifetime, ['total_bills', 'lifetime_net']), { total_bills: 1, lifetime_net: '10000.00' });
            assert.equal(unlinkedProfile.purchase_history.eligible_bill_count, 1);
            assert.deepEqual(await misSummary(), {
                eligible_bills: 4, unlinked_bills: 3, ambiguous_bills: 0, manually_linked_bills: 0, manually_unlinked_bills: 0,
                net_amount: '13200.00', unlinked_net: '3200.00',
            });
            const history = await linkHistory({ user: ADMIN, type: 'bill', key: '2025/7/1949' });
            assert.equal(history.total, 2);
            assert.deepEqual(history.rows.map((row) => [row.action, row.customer?.unique_customer_id ?? null, row.previous.link_method,
                row.previous.customer?.unique_customer_id ?? null, row.actor_name]), [
                ['unlink', null, 'manual', '7/0012', 'Synthetic owner'],
                ['link', '7/0012', 'none', null, 'Synthetic admin'],
            ]);
            const review = await linkReview({ user: ADMIN, state: 'resolved' });
            assert.deepEqual(review.rows.map((row) => [row.entity_key, row.current.link_method]), [['2025/7/1949', 'unlinked']]);
            const search = await directory({ user: OWNER, q: '1949' });
            assert.deepEqual(search.unlinked_bill_matches.bills.map((bill) => [bill.fy_year, bill.branch_id, bill.reason]), [[2025, 7, 'manually_unlinked']]);
            await assert.rejects(changeLink({ user: OWNER, entityType: 'bill', entityKey: '2025/7/1949', action: 'unlink', reason: 'Again',
                requestKey: key('unlink-1949-again') }), { status: 409, errorCode: 'link_unchanged' });

            // A directly linked bill can be unlinked too; the source link no longer applies.
            await changeLink({ user: ADMIN, entityType: 'bill', entityKey: '2025/7/1001', action: 'unlink', reason: 'Wrong customer ID keyed at billing.',
                requestKey: key('unlink-1001') });
            assert.equal((await customerRow('7/0012')).bill_count, 0);
            assert.equal((await billsOf('7/0012')).total, 0);
            await assert.rejects(customerBill({ user: OWNER, uniqueCustomerId: '7/0012', billId: '2025/7/1001' }), { status: 404 });
            /* A source-linked bill a current unlink removed: counted as manually unlinked, and 7/0012 has no purchase left. */
            assert.deepEqual(await misSummary(), {
                eligible_bills: 4, unlinked_bills: 4, ambiguous_bills: 0, manually_linked_bills: 0, manually_unlinked_bills: 1,
                net_amount: '13200.00', unlinked_net: '13200.00',
            });
            assert.equal((await profileOf('7/0012')).lifetime.total_bills, 0);
            assert.equal((await customerRow('7/0012')).cohort, 'unknown', 'no qualifying purchase is left');
            const relink = await changeLink({ user: ADMIN, entityType: 'bill', entityKey: '2025/7/1001', action: 'link', customerId: '7/12',
                reason: 'Correct customer record for the billed ID.', requestKey: key('relink-1001') });
            assert.deepEqual(relink.previous, { link_method: 'none', unique_customer_id: null });
            assert.deepEqual((await billsOf('7/12')).rows.map((row) => [row.unique_bill_id, row.link_method]), [['2025/7/1001', 'manual']]);
            /* U202 cohort: 7/12 had no purchase; the manual link gives it its first qualifying purchase. */
            assert.deepEqual(pick(await misRow('7/12'), ['cohort', 'first_observed_purchase', 'period_bill_count', 'period_net']),
                { cohort: 'first_observed', first_observed_purchase: '2025-05-10', period_bill_count: 1, period_net: '10000.00' });
            const twelve = await customerRow('7/12');
            assert.deepEqual(pick(twelve, ['eligible_bill_count', 'last_qualifying_purchase']), { eligible_bill_count: 1, last_qualifying_purchase: '2025-05-10' });
            assert.deepEqual(pick((await profileOf('7/12')).lifetime, ['total_bills', 'first_purchase']), { total_bills: 1, first_purchase: '2025-05-10' });
            assert.deepEqual(await misSummary(), {
                eligible_bills: 4, unlinked_bills: 3, ambiguous_bills: 0, manually_linked_bills: 1, manually_unlinked_bills: 0,
                net_amount: '13200.00', unlinked_net: '3200.00',
            });
            const timeline = await relatedRecords({ user: OWNER, uniqueCustomerId: '7/12', section: 'timeline' });
            assert.deepEqual(pick(timeline.rows.find((event) => event.event_type === 'purchase'), ['reference', 'detail']),
                { reference: '2025/7/1001', detail: 'Qualifying purchase · invoice 1001 · manually linked' });
            assert.equal(Object.hasOwn(timeline, 'purchase_link_basis'), false, 'the timeline no longer labels purchases source-only');
        });

        await t.test('Kitty accounts: an unmatched account links to a customer; a direct account moves; sections and timeline follow', async () => {
            const kittyOf = (uniqueCustomerId) => relatedRecords({ user: OWNER, uniqueCustomerId, section: 'kitty' });
            assert.equal((await kittyOf('7/12')).total, 0);
            await changeLink({ user: ADMIN, entityType: 'kitty_account', entityKey: '7/0555/G9/00091/2025-01-01', action: 'link', customerId: '7/12',
                reason: 'Kitty enrolment used an old customer ID.', requestKey: key('kitty-0555') });
            const kitty = await kittyOf('7/12');
            assert.equal(kitty.link_overrides, 'ok');
            assert.deepEqual(kitty.rows.map((row) => pick(row, ['scheme_account_no', 'source_customer_id', 'link_method'])), [
                { scheme_account_no: '00091', source_customer_id: '0555', link_method: 'manual' },
            ]);
            const row = await customerRow('7/12');
            assert.deepEqual(pick(row, ['kitty_status', 'kitty_accounts', 'manual_kitty_accounts']), { kitty_status: 'active', kitty_accounts: 1, manual_kitty_accounts: 1 });
            assert.deepEqual((await directory({ user: OWNER, q: '00091' })).rows.map((entry) => entry.unique_customer_id), ['7/12'],
                'the Kitty account number now finds the linked customer');
            const timeline = await relatedRecords({ user: OWNER, uniqueCustomerId: '7/12', section: 'timeline' });
            const opened = timeline.rows.find((event) => event.event_type === 'kitty_opened');
            assert.deepEqual(pick(opened, ['reference', 'detail', 'event_date']), { reference: '00091', detail: 'Kitty opened · manually linked', event_date: '2025-01-01' });
            assert.equal(timeline.link_overrides, 'ok');

            assert.equal((await kittyOf('7/0012')).total, 1);
            await changeLink({ user: OWNER, entityType: 'kitty_account', entityKey: '7/0012/G1/00051/2024-05-01', action: 'link', customerId: '7/99',
                reason: 'Account belongs to the other record.', requestKey: key('kitty-move') });
            assert.equal((await kittyOf('7/0012')).total, 0);
            assert.deepEqual((await kittyOf('7/99')).rows.map((entry) => entry.scheme_account_no), ['00051']);
            assert.equal((await customerRow('7/0012')).kitty_status, 'none');
            const resolved = await linkReview({ user: ADMIN, type: 'kitty_account', state: 'resolved' });
            assert.deepEqual(resolved.rows.map((entry) => [entry.entity_key, entry.reason, entry.current.customer.unique_customer_id]).sort(), [
                ['7/0012/G1/00051/2024-05-01', 'source_linked', '7/99'],
                ['7/0555/G9/00091/2025-01-01', 'customer_not_in_master', '7/12'],
            ]);
            await assert.rejects(changeLink({ user: OWNER, entityType: 'kitty_account', entityKey: '12/0077/G4/00041/2024-01-01', action: 'link',
                customerId: '7/99', reason: 'Wrong showroom', requestKey: key('kitty-other') }), { status: 409, errorCode: 'customer_other_showroom' });
        });

        await t.test('two concurrent links of the same record: one change, the other is refused as unchanged', async () => {
            const count = await events();
            const attempt = (label) => changeLink({ user: ADMIN, entityType: 'bill', entityKey: '2025/7/1006', action: 'link', customerId: '7/99',
                reason: 'Walk-in bill identified from the receipt.', requestKey: key(label) }).then(() => 'linked', (error) => error.errorCode);
            const outcomes = await Promise.all([attempt('race-a'), attempt('race-b')]);
            assert.deepEqual(outcomes.sort(), ['link_unchanged', 'linked']);
            assert.equal(await events(), count + 1);
        });

        await t.test('a change that began first but got the record lock second still wins: current state and history follow lock order', async () => {
            /* Writer A's transaction starts first, then waits (its request-key
               lock is held by another session) while writer B links the same
               bill to a different customer and commits. A then reads B's link
               as its before-state and must become the current link. Ordering
               by the transaction start time (NOW()) kept B current. */
            const bill = '2025/7/1007';
            const count = await events();
            const aKey = key('order-a');
            const holder = await db.connect();
            let first;
            try {
                await holder.query('BEGIN');
                await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`crm-link-request:${aKey}`]);
                first = changeLink({ user: ADMIN, entityType: 'bill', entityKey: bill, action: 'link', customerId: '7/0012',
                    reason: 'Receipt shows Asha paid for this bill.', requestKey: aKey }).then((value) => ({ value }), (error) => ({ error }));
                const waiting = async () => Number((await db.query(`SELECT COUNT(*)::int AS n FROM pg_locks
                     WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)).rows[0].n);
                const deadline = Date.now() + 10_000;
                while (await waiting() < 1) {
                    assert.ok(Date.now() < deadline, 'writer A is waiting on its request lock');
                    await new Promise((resolve) => { setTimeout(resolve, 20); });
                }
                const second = await changeLink({ user: OWNER, entityType: 'bill', entityKey: bill, action: 'link', customerId: '7/99',
                    reason: 'Ravi is the customer on the delivery note.', requestKey: key('order-b') });
                assert.deepEqual(second.previous, { link_method: 'none', unique_customer_id: null });
                await holder.query('COMMIT');
                const outcome = await first;
                assert.ifError(outcome.error);
                const a = outcome.value;
                assert.equal(a.replayed, false);
                assert.deepEqual(a.previous, { link_method: 'manual', unique_customer_id: '7/99' }, 'A replaced B');
                assert.ok(BigInt(a.event.id) > BigInt(second.event.id), 'event ids follow the record lock order');
                assert.ok(new Date(a.event.created_at) >= new Date(second.event.created_at), 'created_at is taken after the record lock');
            } finally {
                await holder.query('ROLLBACK').catch(() => {});
                holder.release();
                await first;
            }
            assert.equal(await events(), count + 2);
            const current = (await db.query(`SELECT action, unique_customer_id FROM crm.v_customer_link_current
                 WHERE entity_type = 'bill' AND entity_key = $1`, [bill])).rows;
            assert.deepEqual(current, [{ action: 'link', unique_customer_id: '7/0012' }], 'the acknowledged later change is current');
            const history = await linkHistory({ user: ADMIN, type: 'bill', key: bill });
            assert.deepEqual(history.rows.map((row) => [row.customer?.unique_customer_id, row.previous.link_method, row.previous.customer?.unique_customer_id ?? null]), [
                ['7/0012', 'manual', '7/99'],
                ['7/99', 'none', null],
            ], 'history is [A, B], matching A\'s previous pointer');
            assert.ok((await billsOf('7/0012')).rows.some((row) => row.unique_bill_id === bill && row.link_method === 'manual'));
            assert.ok(!(await billsOf('7/99')).rows.some((row) => row.unique_bill_id === bill));
        });

        await t.test('profile summary basis: current manual links applied, with the corrections the summary includes per customer', async () => {
            const corrections = async (uniqueCustomerId) => {
                const basis = await profileSummaryLinkBasis(uniqueCustomerId);
                assert.deepEqual(pick(basis, ['basis', 'link_overrides']), { basis: 'source_links_then_current_manual_overrides', link_overrides: 'ok' }, uniqueCustomerId);
                return basis.corrections;
            };
            // 7/0012: gained 1007 (manual), lost 1001 (source, now 7/12) and Kitty 00051 (source, now 7/99).
            assert.deepEqual(await corrections('7/0012'), { bills_added: 1, bills_removed: 1, kitty_accounts_added: 0, kitty_accounts_removed: 1 });
            // 7/99: gained 1006 and Kitty 00051; lost nothing (1007 moved on to 7/0012, and was never its source link).
            assert.deepEqual(await corrections('7/99'), { bills_added: 1, bills_removed: 0, kitty_accounts_added: 1, kitty_accounts_removed: 0 });
            assert.deepEqual(await corrections('7/12'), { bills_added: 1, bills_removed: 0, kitty_accounts_added: 1, kitty_accounts_removed: 0 });
            assert.deepEqual(await corrections('8/0012'), { bills_added: 0, bills_removed: 0, kitty_accounts_added: 0, kitty_accounts_removed: 0 });
            // The profile endpoint carries the label beside the summary, which now applies the links (U202).
            const res = fakeResponse();
            await getCustomer({ user: OWNER, params: { uniqueCustomerId: '7/0012' }, query: {} }, res);
            assert.equal(res.statusCode, 200, JSON.stringify(res.body));
            assert.deepEqual(pick(res.body.lifetime, ['total_bills']), { total_bills: 1 }, '1007 (manual) counts; 1001 (moved to 7/12) does not');
            assert.deepEqual(pick(res.body.summary_link_basis, ['basis', 'link_overrides', 'corrections']), {
                basis: 'source_links_then_current_manual_overrides', link_overrides: 'ok',
                corrections: { bills_added: 1, bills_removed: 1, kitty_accounts_added: 0, kitty_accounts_removed: 1 },
            });
        });

        await t.test('plans with the migration applied: the Bills section reads v_bill_net and the override probe through their indexes', async () => {
            const statements = [];
            pool.query = (sql, params) => { statements.push({ sql, params }); return db.query(sql, params); };
            try {
                assert.equal((await billsOf('7/0012')).link_overrides, 'ok');
            } finally {
                pool.query = db.query.bind(db);
            }
            const effective = statements.filter(({ sql }) => /FROM payments\.v_bill_net v/.test(sql) && /crm\.v_customer_link_current lo/.test(sql));
            assert.ok(effective.length >= 1, 'the Bills section ran the override-aware statement');
            const nodesOf = (node, out = []) => { out.push(node); for (const child of node.Plans || []) nodesOf(child, out); return out; };
            const client = await db.connect();
            try {
                await client.query('SET enable_seqscan = off');
                for (const { sql, params } of effective) {
                    const [explained] = (await client.query(`EXPLAIN (FORMAT JSON) ${sql}`, params)).rows[0]['QUERY PLAN'];
                    const nodes = nodesOf(explained.Plan);
                    const label = sql.includes('LIMIT') ? 'page statement' : 'count statement';
                    assert.equal(nodes.some((node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'v_bill_net'), false,
                        `${label}: no sequential scan of payments.v_bill_net`);
                    const probes = nodes.filter((node) => node['Index Name'] && node['Index Cond']).map((node) => `${node['Index Name']} ${node['Index Cond']}`);
                    assert.ok(probes.some((probe) => /^ix_pay_bill_net_linked_customer .*linked_unique_customer_id/.test(probe)),
                        `${label}: source-linked bills by the linked-customer index (${probes.join('; ')})`);
                    assert.ok(probes.some((probe) => /^ix_pay_bill_net_pk .*unique_bill_id/.test(probe)),
                        `${label}: manually linked bills by the bill key index (${probes.join('; ')})`);
                    // The anti-join may probe per bill (entity_key) or hash the bill overrides (entity_type); both read the entity index.
                    assert.ok(probes.some((probe) => /^idx_customer_link_overrides_entity_order .*entity_(type|key)/.test(probe)),
                        `${label}: the override table is read through its entity index (${probes.join('; ')})`);
                    assert.equal(nodes.some((node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'customer_link_overrides'), false,
                        `${label}: no sequential scan of the override table`);
                }
            } finally {
                await client.query('RESET enable_seqscan').catch(() => {});
                client.release();
            }
        });

        await t.test('the table is append-only: UPDATE, DELETE and TRUNCATE raise 55000', async () => {
            for (const statement of ["UPDATE crm.customer_link_overrides SET reason = 'edited'", 'DELETE FROM crm.customer_link_overrides',
                'TRUNCATE crm.customer_link_overrides']) {
                await assert.rejects(db.query(statement), { code: '55000' }, statement);
            }
        });

        await t.test('branch managers and RSOs get 403 from the service and the controller; nothing is written', async () => {
            const count = await events();
            for (const user of [BRANCH_MANAGER, RSO]) {
                await assert.rejects(changeLink({ user, entityType: 'bill', entityKey: '2025/7/1007', action: 'link', customerId: '7/99',
                    reason: 'x', requestKey: key(`denied-${user.role}`) }), { status: 403 });
                const res = fakeResponse();
                await postCustomerLink({ user, body: { entityType: 'bill', entityKey: '2025/7/1007', action: 'link', customerId: '7/99', reason: 'x',
                    requestKey: key('denied-controller') } }, res);
                assert.equal(res.statusCode, 403);
            }
            assert.equal(await events(), count);
            // The manager still sees the correction in the customers it may open.
            const managed = await relatedRecords({ user: BRANCH_MANAGER, uniqueCustomerId: '7/12', section: 'bills' });
            assert.deepEqual(managed.rows.map((row) => [row.unique_bill_id, row.link_method]), [['2025/7/1001', 'manual']]);
        });

        await t.test('source rows and the bill matview are unchanged after every link and unlink (checksums)', async () => {
            await refreshAnalyticsCache({ force: true });
            assert.deepEqual((await db.query(SOURCE_CHECKSUMS_SQL)).rows[0], before);
            assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM crm.customers')).rows[0].n, 5, 'no customer was merged or created');
        });

        /* U203 (owner decision OQ-06), after the source checksums because it
           writes the customer's contact columns: the customer-level
           do-not-contact endpoint is on. Any staff member with access sets it with a reason;
           only branch_manager and above clear it, for their own showrooms;
           each change writes one audit.entity_change_events row and records
           the source 'customer_profile' on the customer. */
        await t.test('U203: customer-level do not contact: set with a reason by staff, cleared by branch_manager and above, one audit row each', async () => {
            assert.equal(customerContactRestrictionReady(), true, 'both audit whitelists name the customer-level change');
            const auditRows = async () => (await db.query(`SELECT entity_type, entity_id::int AS entity_id, action, actor_type, actor_id, actor_role, reason,
                    source_ref, before_state->>'restriction' AS before_restriction, after_state->>'restriction' AS after_restriction
                  FROM audit.entity_change_events WHERE entity_type = 'customer_contact_restriction' ORDER BY id`)).rows;
            const stored = async (key) => (await db.query(`SELECT id::int AS id, contact_restriction, contact_restriction_source, contact_restriction_reason,
                    contact_restriction_updated_by_type, contact_restriction_updated_by_id
                  FROM crm.customers WHERE unique_customer_id = $1`, [key])).rows[0];
            const asha = await stored('7/0012');
            assert.equal(asha.contact_restriction, 'unknown');
            assert.deepEqual(await auditRows(), []);

            // An RSO with access to their own customer sets it; the reason is required.
            await assert.rejects(changeCustomerContactRestriction({ user: RSO, customerId: '7/0012', next: 'do_not_contact', reason: '  ' }),
                { status: 400, field: 'reason' });
            const set = await changeCustomerContactRestriction({ user: RSO, customerId: '7/0012', next: 'do_not_contact',
                reason: 'Customer asked on the phone not to be called.' });
            assert.deepEqual(pick(set.contact_restriction, ['restriction', 'restricted', 'source']),
                { restriction: 'do_not_contact', restricted: true, source: 'customer_profile' });
            assert.deepEqual(pick(await stored('7/0012'), ['contact_restriction', 'contact_restriction_source', 'contact_restriction_reason',
                'contact_restriction_updated_by_type', 'contact_restriction_updated_by_id']), {
                contact_restriction: 'do_not_contact', contact_restriction_source: 'customer_profile',
                contact_restriction_reason: 'Customer asked on the phone not to be called.',
                contact_restriction_updated_by_type: 'employee', contact_restriction_updated_by_id: 32,
            });
            assert.deepEqual(await auditRows(), [{
                entity_type: 'customer_contact_restriction', entity_id: asha.id, action: 'update', actor_type: 'employee', actor_id: 32,
                actor_role: 'user', reason: 'Customer asked on the phone not to be called.', source_ref: 'PATCH /api/crm/customers/contact-restriction',
                before_restriction: 'unknown', after_restriction: 'do_not_contact',
            }], 'exactly one audit row for the change');

            // Clearing needs branch_manager or above, for their own showrooms; a refusal writes nothing.
            for (const user of [RSO, { role: 'manager', account_type: 'employee', sub: 33, full_name: 'Synthetic floor lead', branch_ids: [7] },
                { role: 'floor_manager', account_type: 'employee', sub: 34, full_name: 'Synthetic floor manager', branch_ids: [7] }]) {
                await assert.rejects(changeCustomerContactRestriction({ user, customerId: '7/0012', next: 'allowed', reason: 'Customer called back' }),
                    (error) => error.status === 403 && error.errorCode === 'contact_restriction_forbidden', user.role);
            }
            const otherShowroomManager = { role: 'branch_manager', account_type: 'employee', sub: 35, full_name: 'Synthetic Delhi manager', branch_ids: [8] };
            await assert.rejects(changeCustomerContactRestriction({ user: otherShowroomManager, customerId: '7/0012', next: 'allowed', reason: 'Not my showroom' }),
                { status: 404 }, 'another showroom\'s branch manager cannot reach the customer');
            const res = fakeResponse();
            await patchCustomerContactRestriction({ user: { role: 'vendor', account_type: 'employee', sub: 36 },
                body: { customerId: '7/0012', next: 'allowed', reason: 'x' } }, res);
            assert.equal(res.statusCode, 403, 'a role outside Customer 360 is refused');
            assert.equal((await auditRows()).length, 1, 'refused changes write no audit row');
            assert.equal((await stored('7/0012')).contact_restriction, 'do_not_contact');

            const cleared = fakeResponse();
            await patchCustomerContactRestriction({ user: BRANCH_MANAGER,
                body: { customerId: '7/0012', next: 'allowed', reason: 'Customer asked to hear about the new collection.' } }, cleared);
            assert.equal(cleared.statusCode, 200, JSON.stringify(cleared.body));
            assert.deepEqual(pick(cleared.body.contact_restriction, ['restriction', 'restricted', 'source']),
                { restriction: 'allowed', restricted: false, source: 'customer_profile' });
            assert.equal(cleared.body.previous.restriction, 'do_not_contact');
            const trail = await auditRows();
            assert.equal(trail.length, 2);
            assert.deepEqual(pick(trail[1], ['actor_role', 'actor_id', 'before_restriction', 'after_restriction']),
                { actor_role: 'branch_manager', actor_id: 31, before_restriction: 'do_not_contact', after_restriction: 'allowed' });
            await assert.rejects(db.query(`DELETE FROM audit.entity_change_events WHERE entity_type = 'customer_contact_restriction'`), { code: '55000' },
                'the audit trail is append-only');
        });

        await t.test('without the migration every reader answers on source links and says storage_not_configured', async () => {
            await db.query(`ALTER VIEW crm.v_customer_link_current RENAME TO v_customer_link_current_hidden;
                ALTER TABLE crm.customer_link_overrides RENAME TO customer_link_overrides_hidden;`);
            try {
                const bills = await quietly(() => billsOf('7/12'));
                assert.equal(bills.link_overrides, 'storage_not_configured');
                assert.equal(bills.total, 0, 'manual links are not applied without the table');
                assert.deepEqual((await billsOf('7/0012')).rows.map((row) => [row.unique_bill_id, row.link_method]), [['2025/7/1001', 'direct']]);
                const row = await customerRow('7/0012');
                assert.equal(row.bill_count, 1);
                assert.equal(row.manual_bill_count, null, 'unknown, never zero');
                const listed = await directory({ user: OWNER, q: '1949' });
                assert.equal(listed.link_overrides, 'storage_not_configured');
                assert.deepEqual(listed.unlinked_bill_matches.bills.map((bill) => bill.reason), ['ambiguous']);
                assert.equal((await relatedRecords({ user: OWNER, uniqueCustomerId: '7/0012', section: 'kitty' })).total, 1);
                assert.equal((await customerBill({ user: OWNER, uniqueCustomerId: '7/0012', billId: '2025/7/1001' })).link_overrides, 'storage_not_configured');
                assert.deepEqual(pick(await profileSummaryLinkBasis('7/0012'), ['basis', 'link_overrides', 'corrections']),
                    { basis: 'source_links_only', link_overrides: 'storage_not_configured', corrections: null });
                /* U202: without the storage the summaries and the MIS fall back to source links; the manual counts are unknown, never 0. */
                assert.deepEqual(pick((await quietly(() => profileOf('7/0012'))).lifetime, ['total_bills']), { total_bills: 1 },
                    'source links only: 1001 counts for its source customer again');
                const plainMis = await quietly(() => customerMis(MIS_SCOPE));
                assert.equal(plainMis.coverage.link_overrides, 'storage_not_configured');
                assert.equal(plainMis.coverage.link_basis, 'source_links_only');
                assert.deepEqual(pick(plainMis.summary, ['manually_linked_bills', 'manually_unlinked_bills', 'ambiguous_bills']),
                    { manually_linked_bills: null, manually_unlinked_bills: null, ambiguous_bills: 1 }, 'the manual counts are unknown, never zero');
                const res = fakeResponse();
                await quietly(() => getCustomerLinkReview({ user: ADMIN, query: {} }, res));
                assert.equal(res.statusCode, 503);
                assert.equal(res.body.code, 'link_overrides_not_configured');
                assert.doesNotMatch(JSON.stringify(res.body), /relation|does not exist/);
            } finally {
                await db.query(`ALTER TABLE crm.customer_link_overrides_hidden RENAME TO customer_link_overrides;
                    ALTER VIEW crm.v_customer_link_current_hidden RENAME TO v_customer_link_current;`);
            }
            // A successful queue read clears the remembered absence at once.
            await linkReview({ user: ADMIN });
            assert.equal((await billsOf('7/12')).link_overrides, 'ok');
            assert.equal((await billsOf('7/12')).total, 1);
        });
    } finally {
        console.log = originalLog;
        pool.query = originalQuery;
        pool.connect = originalConnect;
        resetLinkOverrideCache();
        await db.query('DROP SCHEMA IF EXISTS crm, kitty, payments, sales, core, hr, inventory, collections, audit CASCADE').catch(() => {});
        await disposable.close();
    }
});

after(async () => { await pool.end().catch(() => {}); });
