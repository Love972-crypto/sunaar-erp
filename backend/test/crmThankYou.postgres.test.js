/* W9-05 (CRM-01, CRM-02): thank-you task generator, previewable backfill and
   source-reversal review, against a disposable PostgreSQL database, plus the
   sales cron wiring (no database): the intraday path never generates.

   PostgreSQL part: set CRM_THANK_YOU_TEST_URL to a newly created EMPTY
   loopback database named sunaar_crm_test_<suffix>. The shared guard refuses
   anything else and never creates, reuses or drops a database. Each
   PostgreSQL test rebuilds the suite's own synthetic schemas inside it. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    previewThankYou, backfillThankYou, generateThankYouTasks, reconcileThankYouTasks, runThankYouCatchUp,
    thankYouReviewQueue, needsReviewSql, auditKeyFor, parseWindow, catchUpPlan, uncoveredMonthEnd,
    THANK_YOU_WORKFLOWS, REVIEW_REASONS, GO_LIVE_FLAG, GENERATED_THROUGH_FLAG, MAX_RANGE_DAYS, MONTH_END_RESYNC_SOURCE, addDays,
} from '../src/services/crmThankYou.service.js';
import {
    setSalesCronDependencies, runIntradayNow, runSalesCronNow, runThankYouCatchUpNow, stopSalesCron,
} from '../src/cron/salesDaily.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);
const disposable = await requireDisposableUrl('CRM_THANK_YOU_TEST_URL', /^sunaar_crm_test_[a-z0-9_]+$/);
after(async () => {
    stopSalesCron();
    await disposable.close();
    await pool.end().catch(() => {});
});

/* â”€â”€â”€ Sales cron wiring (no database) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const cronHarness = () => {
    const calls = [];
    const restore = setSalesCronDependencies({
        syncCurrentMonth: async (options) => { calls.push(['syncCurrentMonth', options]); return { yyyyMM: '2026-09', inserted: 3, deleted: 3 }; },
        syncMonth: async (month, options) => { calls.push(['syncMonth', month, options]); return { inserted: 5, deleted: 5 }; },
        syncRecentWindowIfStale: async (options) => {
            calls.push(['syncRecentWindowIfStale', options]);
            return { dates: ['2026-09-19'], results: [{ success: true, inserted: 2, deleted: 1 }] };
        },
        runThankYouCatchUp: async () => { calls.push(['runThankYouCatchUp']); return { status: 'generated', generation: { range: { from: '2026-09-13', to: '2026-09-18' }, inserted: 1, candidates: 1 }, gaps: [], reconcile: { flagged: 0, cleared: 0, source_unavailable: 0 } }; },
        uncoveredMonthEnd: async () => { calls.push(['uncoveredMonthEnd']); return null; },
        midnightAlreadySynced: async () => { calls.push(['midnightAlreadySynced']); return false; },
        bustAnalyticsCache: () => { calls.push(['bustAnalyticsCache']); },
    });
    return { calls, restore, names: () => calls.map(([name]) => name) };
};

test('the intraday sync never calls the thank-you generator and joins the shared per-date lock', async () => {
    const harness = cronHarness();
    try {
        await runIntradayNow();
        await runIntradayNow();
        assert.equal(harness.names().includes('runThankYouCatchUp'), false, 'intraday never generates');
        assert.equal(harness.names().includes('syncCurrentMonth'), false);
        assert.equal(harness.names().includes('syncMonth'), false);
        const syncs = harness.calls.filter(([name]) => name === 'syncRecentWindowIfStale');
        assert.equal(syncs.length, 2);
        /* W2-03: through syncDateIfStale's lock; maxAgeSec 0 always re-pulls
           but joins a refresh of the same date already in flight. */
        for (const [, options] of syncs) assert.deepEqual(options, { source: 'intraday-cron', maxAgeSec: 0 });
        assert.equal(harness.names().filter((name) => name === 'bustAnalyticsCache').length, 2, 'W6-09: a successful sync clears the cache');
    } finally { harness.restore(); }
});

test('the midnight sync generates after a successful sync, and still catches up when the sync already ran', async () => {
    const harness = cronHarness();
    try {
        await runSalesCronNow();
        assert.deepEqual(harness.names(), ['midnightAlreadySynced', 'syncCurrentMonth', 'uncoveredMonthEnd', 'bustAnalyticsCache', 'runThankYouCatchUp']);
        assert.deepEqual(harness.calls[1][1], { source: 'midnight-cron' });
    } finally { harness.restore(); }

    /* A restart after the sync committed but before generation: the sync-once
       guard skips the sync, never the generation. */
    const restarted = cronHarness();
    try {
        setSalesCronDependencies({ midnightAlreadySynced: async () => { restarted.calls.push(['midnightAlreadySynced']); return true; } });
        await runSalesCronNow();
        assert.deepEqual(restarted.names(), ['midnightAlreadySynced', 'uncoveredMonthEnd', 'runThankYouCatchUp']);
    } finally { restarted.restore(); }
});

test('a month whose last day no end-of-day sync covered is re-synced once, before generation, and a failure never re-runs the midnight sync', async () => {
    const harness = cronHarness();
    try {
        setSalesCronDependencies({ uncoveredMonthEnd: async () => { harness.calls.push(['uncoveredMonthEnd']); return { month: '2026-08', last_day: '2026-08-31' }; } });
        await runSalesCronNow();
        assert.deepEqual(harness.names(), ['midnightAlreadySynced', 'syncCurrentMonth', 'uncoveredMonthEnd', 'syncMonth', 'bustAnalyticsCache', 'runThankYouCatchUp']);
        assert.deepEqual(harness.calls[3], ['syncMonth', '2026-08', { source: MONTH_END_RESYNC_SOURCE }]);
    } finally { harness.restore(); }

    const failing = cronHarness();
    try {
        setSalesCronDependencies({
            uncoveredMonthEnd: async () => { failing.calls.push(['uncoveredMonthEnd']); return { month: '2026-08', last_day: '2026-08-31' }; },
            syncMonth: async (month) => { failing.calls.push(['syncMonth', month]); throw new Error('SP down'); },
        });
        await runSalesCronNow();
        assert.deepEqual(failing.names(), ['midnightAlreadySynced', 'syncCurrentMonth', 'uncoveredMonthEnd', 'syncMonth', 'bustAnalyticsCache', 'runThankYouCatchUp'],
            'the current month stays synced and generation still runs');
    } finally {
        stopSalesCron();
        failing.restore();
    }

    /* After a restart the already-synced path repairs the month end too. */
    const restarted = cronHarness();
    try {
        setSalesCronDependencies({
            midnightAlreadySynced: async () => { restarted.calls.push(['midnightAlreadySynced']); return true; },
            uncoveredMonthEnd: async () => { restarted.calls.push(['uncoveredMonthEnd']); return { month: '2026-08', last_day: '2026-08-31' }; },
        });
        await runSalesCronNow();
        assert.deepEqual(restarted.names(), ['midnightAlreadySynced', 'uncoveredMonthEnd', 'syncMonth', 'bustAnalyticsCache', 'runThankYouCatchUp']);
    } finally { restarted.restore(); }
});

test('a thank-you failure never re-runs the sales sync', async () => {
    const harness = cronHarness();
    try {
        setSalesCronDependencies({ runThankYouCatchUp: async () => { harness.calls.push(['runThankYouCatchUp']); throw new Error('generator down'); } });
        await runSalesCronNow();
        assert.equal(harness.names().filter((name) => name === 'syncCurrentMonth').length, 1);
        const manual = await runThankYouCatchUpNow();
        assert.deepEqual(manual, { failed: true });
        assert.equal(harness.names().filter((name) => name === 'syncCurrentMonth').length, 1, 'the retry ladder is the generator\'s own');
    } finally {
        stopSalesCron();
        harness.restore();
    }
});

/* Route guards: probe each guard like Express would (as exportPolicy.test.js does). */
const ROLE_UNIVERSE = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user', 'vendor'];
const admitted = (handles) => ROLE_UNIVERSE.filter((role) => handles.every((handle) => {
    let passed = false;
    const res = { status() { return res; }, json() { return res; } };
    handle({ method: 'GET', user: { role }, params: {}, query: {}, headers: {} }, res, (error) => { passed = !error; });
    return passed;
}));

test('thank-you routes: registered before /follow-ups/:taskId, preview for managers and admins, backfill admin-only', async () => {
    const { default: router } = await import('../src/routes/crm.routes.js');
    const indexOf = (path, method) => router.stack.findIndex((layer) => layer.route?.path === path && layer.route.methods[method]);
    const guardsOf = (path, method) => router.stack[indexOf(path, method)].route.stack.slice(0, -1).map((entry) => entry.handle);
    const detail = indexOf('/follow-ups/:taskId', 'get');
    for (const [path, method] of [['/follow-ups/thank-you/preview', 'get'], ['/follow-ups/thank-you/review', 'get'], ['/follow-ups/thank-you/backfill', 'post']]) {
        assert.ok(indexOf(path, method) >= 0, `${method.toUpperCase()} ${path} is registered`);
        assert.ok(indexOf(path, method) < detail, `${path} precedes /follow-ups/:taskId`);
    }
    assert.deepEqual(admitted(guardsOf('/follow-ups/thank-you/preview', 'get')), ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager']);
    assert.deepEqual(admitted(guardsOf('/follow-ups/thank-you/review', 'get')), ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager']);
    assert.deepEqual(admitted(guardsOf('/follow-ups/thank-you/backfill', 'post')), ['super_admin', 'admin']);
    /* No GET route generates: the only writer is the POST backfill. */
    const controller = await import('../src/controllers/customerWorkflow.controller.js');
    assert.equal(router.stack[indexOf('/follow-ups/thank-you/backfill', 'post')].route.stack.at(-1).handle, controller.thankYouBackfill);
    assert.equal(router.stack[indexOf('/follow-ups/thank-you/preview', 'get')].route.stack.at(-1).handle, controller.thankYouPreview);
});

test('window rules: up to yesterday, at most the capped range, real dates only', () => {
    const now = Date.parse('2026-09-19T06:00:00+05:30');
    assert.deepEqual(parseWindow({}, { now }), { from: '2026-09-12', to: '2026-09-18', days: 7 });
    assert.throws(() => parseWindow({ from: '2026-09-18', to: '2026-09-19' }, { now }), { status: 400, field: 'to' });
    assert.throws(() => parseWindow({ from: '2026-08-01', to: '2026-09-18' }, { now }), { status: 400, field: 'from' });
    assert.throws(() => parseWindow({ from: '2026-02-30', to: '2026-03-02' }, { now }), { status: 400, field: 'from' });
    assert.equal(MAX_RANGE_DAYS, 31);
    assert.equal(auditKeyFor('sale:2026/7/S-1'), 'sale:2026/7/S-1');
    assert.match(auditKeyFor('sale:2026/7/S 8/X'), /^sha256:[0-9a-f]{64}$/);
    assert.match(needsReviewSql('t'), /t\.id/);
    assert.throws(() => needsReviewSql('t; DROP'), /alias/);
    assert.deepEqual(THANK_YOU_WORKFLOWS, { sale: 'thank_you_purchase', kitty_account: 'thank_you_kitty' },
        'thank_you* names keep the CRM MIS thank-you SLA counting these tasks');
});

test('catch-up plan: never before the day go-live was applied, re-check window, unchecked and leaving days', () => {
    /* Go-live and activation on the same day: the window starts there. */
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-15', activatedOn: '2026-09-15', today: '2026-09-19' }),
        { floor: '2026-09-15', window: { from: '2026-09-15', to: '2026-09-18' }, gaps: [], leaving: null });
    /* OQ-02: a go-live note dated before the flag was applied generates
       nothing before the applied day; the earlier days are a gap. */
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-20', activatedOn: '2026-09-26', today: '2026-09-26' }),
        { floor: '2026-09-26', window: null, gaps: [{ from: '2026-09-20', to: '2026-09-25', reason: 'before_activation' }], leaving: null });
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-20', activatedOn: '2026-09-26', previous: null, today: '2026-09-27' }).window,
        { from: '2026-09-26', to: '2026-09-26' });
    /* A flag applied "in the future" (clock skew) generates nothing yet. */
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-15', activatedOn: '2026-09-25', today: '2026-09-20' }),
        { floor: '2026-09-25', window: null, gaps: [], leaving: null });
    /* Daily runs: the day that drops out of the window is re-checked. */
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-15', activatedOn: '2026-09-15', previous: '2026-09-25', today: '2026-09-27' }),
        { floor: '2026-09-15', window: { from: '2026-09-20', to: '2026-09-26' }, gaps: [], leaving: { from: '2026-09-19', to: '2026-09-19' } });
    assert.equal(catchUpPlan({ goLive: '2026-09-15', activatedOn: '2026-09-15', previous: '2026-09-18', today: '2026-09-20' }).leaving, null,
        'nothing leaves while the window still starts at the floor');
    /* The job did not run for 11 days: the unreached days are a gap and the
       last window's days are re-checked as they leave. */
    assert.deepEqual(catchUpPlan({ goLive: '2026-09-15', activatedOn: '2026-09-15', previous: '2026-09-18', today: '2026-09-30' }), {
        floor: '2026-09-15',
        window: { from: '2026-09-23', to: '2026-09-29' },
        gaps: [{ from: '2026-09-19', to: '2026-09-22', reason: 'not_checked' }],
        leaving: { from: '2026-09-15', to: '2026-09-18' },
    });
});

/* â”€â”€â”€ PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/* Synthetic source contracts. core.v_active_branches keeps the production
   shape: it exposes is_active but does NOT filter on it, so a roster read
   that forgets is_active = TRUE would pick up the closed showroom 9. The
   per-(day, showroom) completeness tables and heal queues mirror
   sales-schema.sql and payments-schema.sql (branch_code is the upper-cased
   showroom code). sales.transactions and payments.collections are the fact
   tables the heal detectors read (salesHealing / paymentsHealing
   detectAndQueueMissing, which the catch-up runs before it reconciles). */
const FIXTURE_SCHEMAS = ['core', 'hr', 'crm', 'sales', 'payments', 'kitty'];
const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm; CREATE SCHEMA sales; CREATE SCHEMA payments; CREATE SCHEMA kitty;
    CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, full_name TEXT, emp_code TEXT, is_active BOOLEAN, role TEXT, branch_id INTEGER, branch_ids INTEGER[]);
    CREATE TABLE crm.customers (id BIGINT PRIMARY KEY, branch_id INTEGER NOT NULL, cust_id TEXT NOT NULL, unique_customer_id TEXT UNIQUE,
        name TEXT, mobile TEXT, rso_emp_code INTEGER, UNIQUE (branch_id, cust_id));
    CREATE TABLE crm.system_flags (flag TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), note TEXT);
    CREATE TABLE sales.lines (sale_date DATE NOT NULL, _branch_id INTEGER NOT NULL, invno TEXT, tagid TEXT, qty INTEGER,
        finalsalepricewithtax NUMERIC(18,2), rsoname TEXT);
    CREATE VIEW sales.v_transactions AS
        SELECT l.sale_date, l._branch_id, l.invno, l.tagid, l.qty, l.finalsalepricewithtax, l.rsoname AS rso_name,
            NULLIF(COALESCE((regexp_match(l.rsoname, '([0-9]+)\\s*$'))[1], (regexp_match(l.rsoname, '^\\s*([0-9]+)'))[1]), '')::INTEGER AS rso_emp_code,
            (CASE WHEN EXTRACT(MONTH FROM l.sale_date) >= 4 THEN EXTRACT(YEAR FROM l.sale_date)::int ELSE EXTRACT(YEAR FROM l.sale_date)::int - 1 END) AS bill_fy_year,
            (CASE WHEN EXTRACT(MONTH FROM l.sale_date) >= 4 THEN EXTRACT(YEAR FROM l.sale_date)::int ELSE EXTRACT(YEAR FROM l.sale_date)::int - 1 END)::text
                || '/' || l._branch_id::text || '/' || COALESCE(l.invno, '') AS unique_bill_id
          FROM sales.lines l;
    CREATE VIEW sales.transactions AS SELECT l.sale_date, l._branch_id, l.invno, l.tagid, l.qty, l.finalsalepricewithtax FROM sales.lines l;
    CREATE TABLE sales.sync_log (id BIGSERIAL PRIMARY KEY, month_key TEXT NOT NULL, target_date DATE, sync_kind TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ, source TEXT, sp_rows INTEGER, inserted INTEGER,
        deleted INTEGER, status TEXT, error TEXT);
    CREATE TABLE sales.branch_day_sync (sale_date DATE NOT NULL, branch_code TEXT NOT NULL, bills_count INTEGER NOT NULL DEFAULT 0,
        value_total NUMERIC(18,2) NOT NULL DEFAULT 0, last_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_source TEXT, PRIMARY KEY (sale_date, branch_code));
    CREATE TABLE sales.branch_heal_queue (sale_date DATE NOT NULL, branch_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        attempt_count INTEGER NOT NULL DEFAULT 0, first_detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_attempt_at TIMESTAMPTZ,
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_error TEXT, healed_at TIMESTAMPTZ, healed_value NUMERIC(18,2),
        PRIMARY KEY (sale_date, branch_code));
    CREATE TABLE payments.docs (unique_bill_id TEXT, _branch_id INTEGER, invoice_no TEXT, invoice_date DATE, customer_id TEXT, unique_customer_id TEXT);
    CREATE VIEW payments.v_collections AS SELECT * FROM payments.docs;
    CREATE VIEW payments.collections AS SELECT * FROM payments.docs;
    CREATE TABLE payments.branch_day_sync (invoice_date DATE NOT NULL, branch_code TEXT NOT NULL, bills_count INTEGER NOT NULL DEFAULT 0,
        value_total NUMERIC(18,2) NOT NULL DEFAULT 0, PRIMARY KEY (invoice_date, branch_code));
    CREATE TABLE payments.branch_heal_queue (invoice_date DATE NOT NULL, branch_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        attempt_count INTEGER NOT NULL DEFAULT 0, first_detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_attempt_at TIMESTAMPTZ,
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_error TEXT, healed_at TIMESTAMPTZ, healed_value NUMERIC(18,2),
        PRIMARY KEY (invoice_date, branch_code));
    CREATE TABLE kitty.scheme_customer_accounts (source_record_key TEXT PRIMARY KEY, _branch_id INTEGER, customer_id TEXT NOT NULL,
        scheme_account_no TEXT NOT NULL, enrollment_date DATE, rso_emp_code INTEGER, seen_now BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER PRIMARY KEY, coverage_state TEXT NOT NULL, last_sync_at TIMESTAMPTZ NOT NULL);
    INSERT INTO core.branches VALUES
        (7, 'TST', 'Test showroom', TRUE, '2026-01-01'),
        (8, 'NEW', 'New showroom', TRUE, '2026-09-17'),
        (9, 'OLD', 'Closed showroom', FALSE, '2025-01-01'),
        (10, 'REG', 'Registered showroom', TRUE, NULL);
    INSERT INTO hr.employees VALUES
        (21, 'Asha', '0123', TRUE, 'user', 7, ARRAY[7]),
        (22, 'Ravi', 'E456', TRUE, 'user', 7, ARRAY[7]),
        (23, 'Dup A', '789', TRUE, 'user', 7, ARRAY[7]),
        (24, 'Dup B', '0789', TRUE, 'user', 7, ARRAY[7]),
        (25, 'Other showroom', '123', TRUE, 'user', 8, ARRAY[8]);
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, rso_emp_code) VALUES
        (101, 7, 'C1', '7/C1', 'Customer One', 123), (102, 7, 'C2', '7/C2', 'Customer Two', 456),
        (103, 7, 'C3', '7/C3', 'Restricted customer', 123), (104, 7, 'C4', '7/C4', 'Customer Four', 123),
        (105, 7, 'C5', '7/C5', 'Returned customer', 123), (106, 7, 'C6', '7/C6', 'Kitty customer', 123),
        (107, 7, 'C7', '7/C7', 'Customer Seven', 789), (901, 9, 'C9', '9/C9', 'Closed showroom customer', 123),
        (801, 8, 'C8', '8/C8', 'New showroom customer', 123);`;

/* A clean slate inside the suite's own disposable database: only the
   synthetic schemas this suite created are dropped and rebuilt. */
const freshFixture = async (db) => {
    await db.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS.join(', ')} CASCADE`);
    await db.query(FIXTURE);
    await db.query(await readFile(migrationUrl, 'utf8'));
};

/* What replaceDay / replaceMonth leave behind: one completeness row per
   (day, showroom) that has source rows. */
const refreshCells = (db) => db.query(`DELETE FROM sales.branch_day_sync;
    INSERT INTO sales.branch_day_sync (sale_date, branch_code, bills_count, value_total)
        SELECT l.sale_date, UPPER(b.code), COUNT(DISTINCT l.invno)::int, COALESCE(SUM(l.finalsalepricewithtax), 0)
          FROM sales.lines l JOIN core.branches b ON b.id = l._branch_id GROUP BY l.sale_date, UPPER(b.code);
    DELETE FROM payments.branch_day_sync;
    INSERT INTO payments.branch_day_sync (invoice_date, branch_code, bills_count)
        SELECT d.invoice_date, UPPER(b.code), COUNT(DISTINCT d.invoice_no)::int
          FROM payments.docs d JOIN core.branches b ON b.id = d._branch_id GROUP BY d.invoice_date, UPPER(b.code)`);

const NOW = Date.parse('2026-09-19T06:00:00+05:30');
const clock = { now: NOW };
const at = (ymd, hm = '06:30') => ({ now: Date.parse(`${ymd}T${hm}:00+05:30`) });
const admin = { account_type: 'admin', role: 'super_admin', sub: 1, full_name: 'Synthetic owner' };
const manager8 = { account_type: 'employee', role: 'branch_manager', sub: 30, branch_ids: [8], full_name: 'Branch 8 manager' };
const rso = { account_type: 'employee', role: 'user', sub: 21, emp_code: '0123', branch_ids: [7], full_name: 'Asha' };

const line = (date, branch, invno, qty, amount, rsoName = 'ASHA-0123') => ({ date, branch, invno, qty, amount, rsoName });
const insertLines = (db, lines) => db.query(`INSERT INTO sales.lines (sale_date, _branch_id, invno, tagid, qty, finalsalepricewithtax, rsoname)
    SELECT * FROM unnest($1::date[], $2::int[], $3::text[], $4::text[], $5::int[], $6::numeric[], $7::text[])`, [
    lines.map((item) => item.date), lines.map((item) => item.branch), lines.map((item) => item.invno),
    lines.map((item, index) => `TAG-${item.invno}-${index}`), lines.map((item) => item.qty),
    lines.map((item) => item.amount), lines.map((item) => item.rsoName),
]);
const doc = (branch, invno, date, customer) => ({ bill: `2026/${branch}/${invno}`, branch, invno, date, customer });
const insertDocs = (db, docs) => db.query(`INSERT INTO payments.docs (unique_bill_id, _branch_id, invoice_no, invoice_date, customer_id, unique_customer_id)
    SELECT b, br, i, d, c, br::text || '/' || c FROM unnest($1::text[], $2::int[], $3::text[], $4::date[], $5::text[]) AS u(b, br, i, d, c)`, [
    docs.map((item) => item.bill), docs.map((item) => item.branch), docs.map((item) => item.invno),
    docs.map((item) => item.date), docs.map((item) => item.customer),
]);
const count = async (db, sql, params = []) => Number((await db.query(sql, params)).rows[0].count);
const gapFields = (gaps) => gaps.map(({ from, to, reason, pending_events: pending = null }) => ({ from, to, reason, pending }));
const reviewEventsOf = async (db, sourceRef) => (await db.query(`SELECT a.event_type, a.reason FROM crm.customer_activity_events a
    JOIN crm.customer_tasks t ON t.id = a.task_id WHERE t.source_ref = $1 AND a.event_type LIKE 'source_review%' ORDER BY a.id`, [sourceRef])).rows;

/* Runs `work` with the application pool pointed at the disposable database. */
const withDisposablePool = async (work) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    try {
        pool.query = disposable.pool.query.bind(disposable.pool);
        pool.connect = disposable.pool.connect.bind(disposable.pool);
        await work(disposable.pool);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
};

test('disposable PostgreSQL: not configured until go-live, previewed backfill, idempotent generation, review on reversal', {
    skip: disposable.skip,
    timeout: 180000,
}, () => withDisposablePool(async (db) => {
    await freshFixture(db);

    /* Sales, showroom 7 (window 12-18 Sep 2026, go-live 15 Sep). */
    await insertLines(db, [
        line('2026-09-16', 7, 'S-1', 1, 50000),                                  // candidate, RSO 123 â†’ Asha
        line('2026-09-14', 7, 'S-2', 1, 20000),                                  // before go-live
        line('2026-09-16', 7, 'S-3', 1, 15000),                                  // ambiguous (two customers)
        line('2026-09-17', 7, 'S-4', 1, 12000),                                  // unlinked (no payment document)
        line('2026-09-18', 7, 'S-5', 1, 18000),                                  // no midnight re-sync yet
        line('2026-09-16', 7, 'S-6', 1, 22000),                                  // restricted customer
        line('2026-09-16', 7, 'S-7', 1, 10000), line('2026-09-17', 7, 'S-7', -1, -10000), // fully returned
        line('2026-09-17', 7, 'S 8/X', 1, 9000, 'DUP-789'),                      // candidate, two RSO matches â†’ open
        line('2026-09-16', 7, 'S-9', 1, 10000, 'ASHA-123'), line('2026-09-16', 7, 'S-9', 1, 30000, 'RAVI-456'), // RSO by value â†’ Ravi
        line('2026-09-16', 9, 'S-90', 1, 40000),                                 // closed showroom: not in the roster
        line('2026-09-16', 8, 'S-80', 1, 40000),                                 // before showroom 8's active_since
    ]);
    await insertDocs(db, [
        doc(7, 'S-1', '2026-09-16', 'C1'), doc(7, 'S-2', '2026-09-14', 'C1'),
        doc(7, 'S-3', '2026-09-16', 'C2'), doc(7, 'S-3', '2026-09-16', 'C4'),
        doc(7, 'S-5', '2026-09-18', 'C4'), doc(7, 'S-6', '2026-09-16', 'C3'), doc(7, 'S-7', '2026-09-16', 'C5'),
        doc(7, 'S 8/X', '2026-09-17', 'C7'), doc(7, 'S-9', '2026-09-16', 'C2'),
        doc(9, 'S-90', '2026-09-16', 'C9'), doc(8, 'S-80', '2026-09-16', 'C8'),
    ]);
    await refreshCells(db);
    /* The midnight month sync of 18 Sep covered the month through 17 Sep.
       An intraday refresh of 18 Sep never makes a bill authoritative. */
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at) VALUES
        ('2026-09', '2026-09-17', 'month', 'midnight-cron', 'success', '2026-09-18T00:00:10+05:30', '2026-09-18T00:02:00+05:30'),
        ('2026-09', '2026-09-18', 'day', 'intraday-cron', 'success', '2026-09-18T23:50:00+05:30', '2026-09-18T23:51:00+05:30'),
        ('2026-09', '2026-09-18', 'month', 'midnight-cron', 'failed', '2026-09-19T00:00:10+05:30', '2026-09-19T00:01:00+05:30')`);
    /* Kitty: the 00:05 snapshot of 18 Sep covered showroom 7. */
    await db.query(`INSERT INTO kitty.scheme_customer_accounts VALUES
            ('KA-1', 7, 'C6', 'K0001', '2026-09-17', 123, TRUE),
            ('KA-2', 7, 'C-NONE', 'K0002', '2026-09-17', 123, TRUE),
            ('KA-3', 7, 'C1', 'K0003', '2026-09-18', 456, TRUE);
        INSERT INTO kitty.scheme_calling_branch_sync VALUES (7, 'covered', '2026-09-18T00:05:00+05:30'), (8, 'missing', '2026-09-18T00:05:00+05:30')`);

    /* Not configured: zero candidates, nothing written, anywhere. */
    const idle = await previewThankYou({ user: admin, from: '2026-09-12', to: '2026-09-18' }, clock);
    assert.equal(idle.status, 'not_configured');
    assert.equal(idle.reason, 'not_configured');
    assert.equal(idle.totals.candidates, 0);
    assert.deepEqual(idle.rows, []);
    assert.equal(idle.policy.restriction_basis, 'not_recorded', 'no restriction column applied yet');
    /* U186 (19-Sep-2026): the six working rules are owner-confirmed, no longer provisional. */
    assert.doesNotMatch(idle.policy.max_range_basis, /provisional/i);
    assert.match(idle.policy.max_range_basis, /owner-confirmed 19-Sep-2026/);
    assert.equal(idle.policy.rules_status, 'owner_confirmed_2026-09-19');
    for (const [key, value] of Object.entries(idle.policy).filter(([name]) => name.endsWith('_basis'))) {
        assert.doesNotMatch(JSON.stringify(value), /provisional/i, `${key} no longer calls itself provisional`);
    }
    assert.deepEqual(await generateThankYouTasks({ from: '2026-09-12', to: '2026-09-18' }, clock),
        { status: 'not_configured', reason: 'not_configured', range: { from: '2026-09-12', to: '2026-09-18', days: 7 }, candidates: 0, inserted: 0, by_source: { sale: 0, kitty_account: 0 } });
    assert.deepEqual(await runThankYouCatchUp(clock), { status: 'not_configured', reason: 'not_configured', generation: null, gaps: [], reconcile: null });
    await assert.rejects(backfillThankYou({ user: admin, from: '2026-09-12', to: '2026-09-18', requestKey: 'backfill-not-configured-01', expectedCandidateCount: 0 }, clock),
        (error) => error.status === 409 && error.errorCode === 'thank_you_not_configured');
    await db.query(`INSERT INTO crm.system_flags (flag, note) VALUES ($1, 'not-a-date')`, [GO_LIVE_FLAG]);
    assert.equal((await previewThankYou({ user: admin }, clock)).reason, 'go_live_invalid');
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_tasks'), 0);

    /* W9-02's approved column: a do_not_call customer is skipped. Go-live
       15 Sep, applied that same morning. */
    await db.query(`ALTER TABLE crm.customers ADD COLUMN contact_restriction TEXT NOT NULL DEFAULT 'unknown';
        UPDATE crm.customers SET contact_restriction='do_not_call' WHERE id=103;
        UPDATE crm.system_flags SET note='2026-09-15', applied_at='2026-09-15T08:00:00+05:30' WHERE flag='${GO_LIVE_FLAG}'`);

    /* Preview: counts by reason per showroom, candidates fixed 50. */
    const preview = await previewThankYou({ user: admin, from: '2026-09-12', to: '2026-09-18', page: 99 }, clock);
    assert.equal(preview.status, 'ready');
    assert.equal(preview.go_live, '2026-09-15');
    assert.equal(preview.activated_on, '2026-09-15');
    assert.equal(preview.automatic_from, '2026-09-15');
    assert.deepEqual(preview.recorded_gaps, []);
    assert.equal(preview.policy.restriction_basis, 'crm_customers_contact_restriction');
    assert.doesNotMatch(preview.policy.max_range_basis, /provisional/i, 'U186: the 31-day cap is owner-confirmed');
    assert.equal(preview.policy.max_range_days, MAX_RANGE_DAYS);
    assert.deepEqual(preview.totals, {
        candidates: 4,
        already_tasked: 0,
        excluded: { not_qualifying: 1, unlinked: 2, ambiguous: 1, before_go_live: 1, not_yet_authoritative: 2, restricted: 1 },
        unassigned: 1,
        overdue_on_creation: 4,
        by_source: { sale: 3, kitty_account: 1 },
    });
    assert.equal(preview.total, 4);
    assert.equal(preview.page, 1, 'an out-of-range page lands on the last page');
    assert.equal(preview.perPage, 50);
    assert.deepEqual(preview.rows.map((row) => [row.source_type, row.source_ref, row.event_date, row.assigned_employee_id]), [
        ['sale', '2026/7/S-1', '2026-09-16', 21],
        ['sale', '2026/7/S-9', '2026-09-16', 22],
        ['kitty_account', 'KA-1', '2026-09-17', 21],
        ['sale', '2026/7/S 8/X', '2026-09-17', null],
    ]);
    assert.equal(preview.rows[3].assignee_matches, 2, 'two active employees carry emp number 789: left open');
    assert.equal(Date.parse(preview.rows[0].due_at), Date.parse('2026-09-18T00:00:00+05:30'), 'end of the purchase day + 24 hours');
    /* Roster: active showrooms only; missing is not zero. */
    assert.deepEqual(preview.showrooms.map((row) => [row.code, row.coverage, row.coverage_state, row.candidates]), [
        ['NEW', false, 'no_observed_source', null],
        ['REG', false, 'registered_not_trading', null],
        ['TST', true, 'observed_source', 4],
    ]);
    assert.equal(preview.showrooms.find((row) => row.code === 'TST').excluded.unlinked, 2);

    /* Scope: a manager sees only their showrooms; an RSO has no preview. */
    const managerView = await previewThankYou({ user: manager8, branchIds: '7,8' }, clock);
    assert.deepEqual(managerView.showrooms.map((row) => row.code), ['NEW']);
    assert.equal(managerView.totals.candidates, 0);
    await assert.rejects(previewThankYou({ user: rso }, clock), { status: 403 });

    /* Backfill: admin only, capped, and bound to the previewed count. */
    const request = { user: admin, from: '2026-09-12', to: '2026-09-18', requestKey: 'backfill-request-000001' };
    await assert.rejects(backfillThankYou({ ...request, user: manager8, expectedCandidateCount: 4 }, clock), { status: 403 });
    await assert.rejects(backfillThankYou({ ...request, from: '2026-08-01', expectedCandidateCount: 4 }, clock), { status: 400, field: 'from' });
    await assert.rejects(backfillThankYou({ ...request, to: '2026-09-19', expectedCandidateCount: 4 }, clock), { status: 400, field: 'to' });
    await assert.rejects(backfillThankYou({ ...request, requestKey: 'short', expectedCandidateCount: 4 }, clock), { status: 400, field: 'requestKey' });
    await assert.rejects(backfillThankYou({ ...request, expectedCandidateCount: 3 }, clock),
        (error) => error.status === 409 && error.errorCode === 'candidate_count_changed' && error.details.candidate_count === 4);
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_tasks'), 0, 'a count mismatch writes nothing');
    const backfill = await backfillThankYou({ ...request, expectedCandidateCount: preview.total }, clock);
    assert.equal(backfill.inserted, preview.total, 'preview count equals backfill inserted count');
    assert.equal(backfill.replayed, false);
    assert.deepEqual(backfill.by_source, { sale: 3, kitty_account: 1 });
    const replay = await backfillThankYou({ ...request, expectedCandidateCount: preview.total }, clock);
    assert.equal(replay.replayed, true);
    assert.equal(replay.inserted, 4);
    await assert.rejects(backfillThankYou({ ...request, expectedCandidateCount: 0 }, clock),
        (error) => error.status === 409 && error.errorCode === 'request_key_reused');
    const rerun = await backfillThankYou({ ...request, requestKey: 'backfill-request-000002', expectedCandidateCount: 0 }, clock);
    assert.equal(rerun.inserted, 0, 're-running the backfill inserts nothing');

    const tasks = (await db.query(`SELECT id, customer_id::int AS customer_id, workflow, source_type, source_ref, source_event_key, reason,
            assigned_employee_id, task_state, due_at FROM crm.customer_tasks ORDER BY source_event_key COLLATE "C"`)).rows;
    assert.deepEqual(tasks.map((task) => [task.workflow, task.source_type, task.source_ref, task.source_event_key, task.customer_id, task.assigned_employee_id, task.task_state]), [
        ['thank_you_kitty', 'kitty_account', 'KA-1', 'kitty_open:KA-1', 106, 21, 'assigned'],
        ['thank_you_purchase', 'sale', '2026/7/S 8/X', 'sale:2026/7/S 8/X', 107, null, 'open'],
        ['thank_you_purchase', 'sale', '2026/7/S-1', 'sale:2026/7/S-1', 101, 21, 'assigned'],
        ['thank_you_purchase', 'sale', '2026/7/S-9', 'sale:2026/7/S-9', 102, 22, 'assigned'],
    ]);
    for (const task of tasks) assert.doesNotMatch(task.reason, /S-\d|S 8/, 'bill numbers stay behind the Customer 360 bill policy');
    assert.equal(tasks.find((task) => task.source_ref === 'KA-1').reason, 'Thank-you call: new Kitty account opened on 17 Sep 2026.');
    const events = (await db.query(`SELECT event_type, actor_type, actor_id, actor_name, request_key, task_id::int AS task_id
        FROM crm.customer_activity_events ORDER BY id`)).rows;
    assert.equal(events.length, 4);
    assert.ok(events.every((event) => event.event_type === 'task_generated' && event.actor_type === 'system'
        && event.actor_id === null && event.actor_name === 'crm-thank-you-backfill'));
    assert.ok(events.some((event) => /^system:crm-thank-you-backfill:task_generated:sha256:[0-9a-f]{64}$/.test(event.request_key)),
        'an invoice number with unsafe characters is audited under its digest');
    const afterBackfill = await previewThankYou({ user: admin, from: '2026-09-12', to: '2026-09-18' }, clock);
    assert.equal(afterBackfill.totals.candidates, 0);
    assert.equal(afterBackfill.totals.already_tasked, 4);

    /* The midnight sync of 19 Sep covers 18 Sep; the next Kitty snapshot
       covers showroom 7 after 18 Sep. Two more events become eligible. */
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at)
        VALUES ('2026-09', '2026-09-18', 'month', 'midnight-cron-retry', 'success', '2026-09-19T00:05:00+05:30', '2026-09-19T00:07:00+05:30');
        UPDATE kitty.scheme_calling_branch_sync SET last_sync_at='2026-09-19T00:05:00+05:30' WHERE branch_id=7`);
    const first = await runThankYouCatchUp(clock);
    assert.equal(first.status, 'generated');
    assert.deepEqual(first.generation.range, { from: '2026-09-15', to: '2026-09-18' });
    assert.equal(first.generation.inserted, 2);
    assert.deepEqual(first.generation.by_source, { sale: 1, kitty_account: 1 });
    assert.equal(first.generation.overdue_on_creation, 0, 'events of 18 Sep are due at 20 Sep 00:00 IST');
    assert.deepEqual(first.gaps, []);
    assert.deepEqual(first.reconcile, { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 0 });
    const second = await runThankYouCatchUp(clock);
    assert.equal(second.generation.inserted, 0, 'running the generator twice gives one task per bill');
    assert.equal(second.generation.candidates, 0);
    assert.deepEqual(second.gaps, []);
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_tasks'), 6);
    assert.equal(await count(db, 'SELECT COUNT(*) FROM (SELECT workflow, source_event_key FROM crm.customer_tasks GROUP BY 1, 2 HAVING COUNT(*) > 1) d'), 0);
    assert.equal((await db.query('SELECT note FROM crm.system_flags WHERE flag=$1', [GENERATED_THROUGH_FLAG])).rows[0].note, '2026-09-18');
    const generatedEvents = (await db.query(`SELECT a.actor_name, t.source_ref, t.assigned_employee_id FROM crm.customer_activity_events a
        JOIN crm.customer_tasks t ON t.id=a.task_id WHERE a.actor_name='crm-thank-you' ORDER BY t.source_ref`)).rows;
    assert.deepEqual(generatedEvents, [
        { actor_name: 'crm-thank-you', source_ref: '2026/7/S-5', assigned_employee_id: 21 },
        { actor_name: 'crm-thank-you', source_ref: 'KA-3', assigned_employee_id: 22 },
    ]);

    /* Concurrent generation for the same bill writes one row. */
    await insertLines(db, [line('2026-09-18', 7, 'S-10', 1, 7000)]);
    await insertDocs(db, [doc(7, 'S-10', '2026-09-18', 'C1')]);
    await refreshCells(db);
    const racing = await Promise.all([
        generateThankYouTasks({ from: '2026-09-18', to: '2026-09-18' }, clock),
        generateThankYouTasks({ from: '2026-09-18', to: '2026-09-18' }, clock),
    ]);
    assert.equal(racing.reduce((sum, result) => sum + result.inserted, 0), 1);
    assert.equal(await count(db, `SELECT COUNT(*) FROM crm.customer_tasks WHERE source_event_key='sale:2026/7/S-10'`), 1);
    assert.equal(await count(db, `SELECT COUNT(*) FROM crm.customer_activity_events a JOIN crm.customer_tasks t ON t.id=a.task_id
        WHERE t.source_event_key='sale:2026/7/S-10'`), 1);

    /* Reversal (OQ-15): a pending task whose bill disappeared, was fully
       returned, or whose Kitty account left the source moves to review;
       nothing is cancelled; a completed task is never touched. The
       showroom-days are present in the source (other bills remain). */
    await db.query(`UPDATE crm.customer_tasks SET task_state='completed', completed_at=NOW() WHERE source_ref='2026/7/S-9'`);
    await insertLines(db, [
        line('2026-09-18', 7, 'S-9', -1, -10000, 'ASHA-123'), line('2026-09-18', 7, 'S-9', -1, -30000, 'RAVI-456'),
        line('2026-09-18', 7, 'S 8/X', -1, -9000, 'DUP-789'),
    ]);
    await db.query(`DELETE FROM sales.lines WHERE invno='S-1'; UPDATE kitty.scheme_customer_accounts SET seen_now=FALSE WHERE source_record_key='KA-1'`);
    await refreshCells(db);
    const statesBefore = (await db.query('SELECT id, task_state, version, due_at, assigned_employee_id FROM crm.customer_tasks ORDER BY id')).rows;
    const eventCount = await count(db, 'SELECT COUNT(*) FROM crm.customer_activity_events');
    const reconciled = await reconcileThankYouTasks(clock);
    assert.deepEqual(reconciled, { checked: 6, flagged: 3, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 0 });
    assert.deepEqual((await db.query('SELECT id, task_state, version, due_at, assigned_employee_id FROM crm.customer_tasks ORDER BY id')).rows, statesBefore,
        'review never changes a task: no cancel, no delete, no reassignment');
    const reviewEvents = (await db.query(`SELECT t.source_ref, a.event_type, a.actor_type, a.actor_name, a.reason, a.before_state = a.after_state AS unchanged
        FROM crm.customer_activity_events a JOIN crm.customer_tasks t ON t.id=a.task_id
        WHERE a.event_type LIKE 'source_review%' ORDER BY t.source_ref COLLATE "C"`)).rows;
    assert.deepEqual(reviewEvents, [
        { source_ref: '2026/7/S 8/X', event_type: 'source_review_required', actor_type: 'system', actor_name: 'crm-thank-you-reconciler', reason: REVIEW_REASONS.fully_returned, unchanged: true },
        { source_ref: '2026/7/S-1', event_type: 'source_review_required', actor_type: 'system', actor_name: 'crm-thank-you-reconciler', reason: REVIEW_REASONS.bill_missing, unchanged: true },
        { source_ref: 'KA-1', event_type: 'source_review_required', actor_type: 'system', actor_name: 'crm-thank-you-reconciler', reason: REVIEW_REASONS.kitty_account_missing, unchanged: true },
    ]);
    assert.equal(await count(db, `SELECT COUNT(*) FROM crm.customer_activity_events a JOIN crm.customer_tasks t ON t.id=a.task_id
        WHERE t.source_ref='2026/7/S-9'`), 1, 'the completed task keeps only its generation event');
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 3, source_unavailable: 0 },
        're-running appends nothing');
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_activity_events'), eventCount + 3);

    const queue = await thankYouReviewQueue({ user: admin, page: 5 });
    assert.equal(queue.total, 3);
    assert.equal(queue.page, 1);
    assert.deepEqual(queue.rows.map((row) => row.review_reason).sort(), ['bill_missing', 'fully_returned', 'kitty_account_missing']);
    assert.equal((await thankYouReviewQueue({ user: manager8 })).total, 0, 'a manager sees only their showrooms');
    await assert.rejects(thankYouReviewQueue({ user: rso }), { status: 403 });

    /* The bill comes back (a re-sync restored it): the flag clears. */
    await insertLines(db, [line('2026-09-16', 7, 'S-1', 1, 50000)]);
    await refreshCells(db);
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 1, still_flagged: 2, source_unavailable: 0 });
    assert.equal((await thankYouReviewQueue({ user: admin })).total, 2);
    const flags = (await db.query(`SELECT t.source_ref, ${needsReviewSql('t')} AS needs_review FROM crm.customer_tasks t ORDER BY t.source_ref`)).rows;
    assert.deepEqual(flags.filter((row) => row.needs_review).map((row) => row.source_ref), ['2026/7/S 8/X', 'KA-1']);

    /* The reason of a flagged task changes (the returned bill is now gone
       entirely): one more review event carries the new reason. */
    await db.query(`DELETE FROM sales.lines WHERE invno='S 8/X'`);
    await refreshCells(db);
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 1, cleared: 0, still_flagged: 1, source_unavailable: 0 });
    assert.deepEqual(await reviewEventsOf(db, '2026/7/S 8/X'), [
        { event_type: 'source_review_required', reason: REVIEW_REASONS.fully_returned },
        { event_type: 'source_review_required', reason: REVIEW_REASONS.bill_missing },
    ]);
    assert.equal((await thankYouReviewQueue({ user: admin })).rows.find((row) => row.source_ref === '2026/7/S 8/X').review_reason, 'bill_missing');
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 2, source_unavailable: 0 });

    /* A source outage is not a reversal: the SP omitted showroom TST for
       18 Sep, so the day sync removed every TST bill of that day and wrote
       no completeness row for it. Its pending tasks are left alone. */
    const outageEvents = await count(db, 'SELECT COUNT(*) FROM crm.customer_activity_events');
    await db.query(`DELETE FROM sales.lines WHERE _branch_id=7 AND sale_date='2026-09-18'`);
    await refreshCells(db);
    assert.equal(await count(db, `SELECT COUNT(*) FROM sales.branch_day_sync WHERE sale_date='2026-09-18' AND branch_code='TST'`), 0);
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 2, source_unavailable: 2 },
        'S-5 and S-10 are not flagged while their showroom-day is missing');
    /* The healer queues the missing cell: a flagged task of that showroom
       whose bill spans the day waits too (a return could be hidden). */
    await db.query(`INSERT INTO sales.branch_heal_queue (sale_date, branch_code, status) VALUES ('2026-09-18', 'TST', 'pending')`);
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 1, source_unavailable: 3 });
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_activity_events'), outageEvents, 'an outage appends nothing');
    assert.deepEqual(await reviewEventsOf(db, '2026/7/S-5'), []);
    assert.deepEqual(await reviewEventsOf(db, '2026/7/S-10'), []);
    /* Healed: the day is back and nothing was ever flagged for it. */
    await insertLines(db, [
        line('2026-09-18', 7, 'S-5', 1, 18000), line('2026-09-18', 7, 'S-10', 1, 7000),
        line('2026-09-18', 7, 'S-9', -1, -10000, 'ASHA-123'), line('2026-09-18', 7, 'S-9', -1, -30000, 'RAVI-456'),
    ]);
    await db.query(`UPDATE sales.branch_heal_queue SET status='healed' WHERE sale_date='2026-09-18'`);
    await refreshCells(db);
    assert.deepEqual(await reconcileThankYouTasks(clock), { checked: 6, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 2, source_unavailable: 0 });
    assert.equal(await count(db, 'SELECT COUNT(*) FROM crm.customer_activity_events'), outageEvents);

    await assert.rejects(db.query(`UPDATE crm.customer_activity_events SET reason='overwrite' WHERE event_type='source_review_required'`), { code: '55000' });
    await assert.rejects(db.query(`DELETE FROM crm.customer_activity_events WHERE event_type='task_generated'`), { code: '55000' });

    /* The job did not run for 11 days: the unreached days are recorded for
       an admin backfill with preview, never generated unpreviewed, and the
       backfill that covers them resolves the gap. */
    const later = { now: Date.parse('2026-09-30T06:00:00+05:30') };
    const resumed = await runThankYouCatchUp(later);
    assert.deepEqual(resumed.generation.range, { from: '2026-09-23', to: '2026-09-29' });
    assert.deepEqual(gapFields(resumed.gaps), [{ from: '2026-09-19', to: '2026-09-22', reason: 'not_checked', pending: null }]);
    const gapPreview = await previewThankYou({ user: admin, from: '2026-09-19', to: '2026-09-22' }, later);
    assert.deepEqual(gapFields(gapPreview.recorded_gaps), [{ from: '2026-09-19', to: '2026-09-22', reason: 'not_checked', pending: null }]);
    assert.equal(gapPreview.recorded_gaps[0].detected_on, '2026-09-30');
    assert.equal(gapPreview.generated_through, '2026-09-29');
    assert.deepEqual(gapFields((await runThankYouCatchUp(later)).gaps), [], 'a gap is recorded once');
    /* A backfill limited to some showrooms does not settle an all-showroom gap. */
    const partial = await backfillThankYou({ user: admin, from: '2026-09-19', to: '2026-09-22', branchIds: '7', requestKey: 'gap-backfill-showroom-7', expectedCandidateCount: gapPreview.total }, later);
    assert.deepEqual(partial.resolved_gaps, []);
    const settled = await backfillThankYou({ user: admin, from: '2026-09-19', to: '2026-09-22', requestKey: 'gap-backfill-all-000001', expectedCandidateCount: gapPreview.total }, later);
    assert.deepEqual(settled.resolved_gaps, [{ from: '2026-09-19', to: '2026-09-22', reason: 'not_checked' }]);
    assert.deepEqual((await previewThankYou({ user: admin, from: '2026-09-19', to: '2026-09-22' }, later)).recorded_gaps, []);
    const stored = JSON.parse((await db.query(`SELECT note FROM crm.system_flags WHERE flag='crm_thank_you_gap:2026-09-19:2026-09-22'`)).rows[0].note);
    assert.equal(stored.resolved_by_request_key, 'gap-backfill-all-000001', 'the resolved gap keeps its history');
}));

test('disposable PostgreSQL: a go-live dated before activation, a nine-day sales-sync outage and a failed month-end sync are recorded, never silently skipped', {
    skip: disposable.skip,
    timeout: 180000,
}, () => withDisposablePool(async (db) => {
    await freshFixture(db);
    /* Showroom 7, customer C1, RSO Asha. Go-live is dated 25 Sep, but the
       owner applied the flag on 28 Sep. */
    await db.query(`INSERT INTO crm.system_flags (flag, note, applied_at) VALUES ($1, '2026-09-25', '2026-09-28T10:00:00+05:30')`, [GO_LIVE_FLAG]);
    const bills = [['B-25', '2026-09-25'], ['B-28', '2026-09-28'], ['B-30', '2026-09-30'], ['B-O2', '2026-10-02']];
    await insertLines(db, bills.map(([invno, date]) => line(date, 7, invno, 1, 25000)));
    await insertDocs(db, bills.map(([invno, date]) => doc(7, invno, date, 'C1')));
    await refreshCells(db);
    /* September is covered through 29 Sep; every midnight attempt of 1 Oct
       (which would have covered 30 Sep) failed. October: the 2 Oct sync
       covered 1 Oct, then the sync failed from 3 Oct to 11 Oct. */
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at) VALUES
        ('2026-09', '2026-09-28', 'month', 'midnight-cron', 'success', '2026-09-29T00:01:00+05:30', '2026-09-29T00:03:00+05:30'),
        ('2026-09', '2026-09-29', 'month', 'midnight-cron', 'success', '2026-09-30T00:01:00+05:30', '2026-09-30T00:03:00+05:30'),
        ('2026-09', '2026-09-30', 'month', 'midnight-cron', 'failed', '2026-10-01T00:01:00+05:30', '2026-10-01T00:02:00+05:30'),
        ('2026-09', '2026-09-30', 'month', 'midnight-cron-retry', 'failed', '2026-10-01T23:45:00+05:30', '2026-10-01T23:46:00+05:30'),
        ('2026-10', '2026-10-01', 'month', 'midnight-cron', 'success', '2026-10-02T00:01:00+05:30', '2026-10-02T00:03:00+05:30'),
        ('2026-10', '2026-10-02', 'month', 'midnight-cron', 'failed', '2026-10-03T00:01:00+05:30', '2026-10-03T00:02:00+05:30'),
        ('2026-10', '2026-10-10', 'month', 'midnight-cron', 'failed', '2026-10-11T00:01:00+05:30', '2026-10-11T00:02:00+05:30'),
        ('2026-10', '2026-10-11', 'day', 'intraday-cron', 'success', '2026-10-11T12:00:00+05:30', '2026-10-11T12:01:00+05:30')`);

    /* The catch-up runs every morning from 29 Sep to 11 Oct. */
    const runs = [];
    for (let day = '2026-09-29'; day <= '2026-10-11'; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
        runs.push([day, await runThankYouCatchUp(at(day))]);
    }
    const firstRun = runs[0][1];
    /* OQ-02: nothing before the applied day is generated automatically. */
    assert.deepEqual(firstRun.generation.range, { from: '2026-09-28', to: '2026-09-28' });
    assert.equal(firstRun.generation.inserted, 1);
    assert.equal(firstRun.generation.overdue_on_creation, 0);
    assert.equal(firstRun.automatic_from, '2026-09-28');
    assert.deepEqual(runs.map(([day, run]) => [day, gapFields(run.gaps)]).filter(([, gaps]) => gaps.length), [
        ['2026-09-29', [{ from: '2026-09-25', to: '2026-09-27', reason: 'before_activation', pending: null }]],
        /* 30 Sep left the window still waiting for the month-end sync. */
        ['2026-10-08', [{ from: '2026-09-30', to: '2026-09-30', reason: 'not_yet_authoritative', pending: 1 }]],
        /* 2 Oct left the window during the nine-day outage. */
        ['2026-10-10', [{ from: '2026-10-02', to: '2026-10-02', reason: 'not_yet_authoritative', pending: 1 }]],
    ]);
    assert.deepEqual((await db.query('SELECT source_ref FROM crm.customer_tasks ORDER BY source_ref')).rows.map((row) => row.source_ref), ['2026/7/B-28']);
    /* The low-level generator is clamped to the applied day as well. */
    const clamped = await generateThankYouTasks({ from: '2026-09-25', to: '2026-09-28' }, at('2026-09-29'));
    assert.deepEqual([clamped.range, clamped.inserted], [{ from: '2026-09-28', to: '2026-09-28' }, 0]);

    /* The sync recovers on 12 Oct: its window no longer reaches 2 Oct. */
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at)
        VALUES ('2026-10', '2026-10-11', 'month', 'midnight-cron', 'success', '2026-10-12T00:01:00+05:30', '2026-10-12T00:03:00+05:30')`);
    const recovered = await runThankYouCatchUp(at('2026-10-12'));
    assert.deepEqual([recovered.generation.range, recovered.generation.inserted, recovered.gaps], [{ from: '2026-10-05', to: '2026-10-11' }, 0, []]);
    const open = await previewThankYou({ user: admin, from: '2026-09-25', to: '2026-10-02' }, at('2026-10-12'));
    assert.deepEqual(gapFields(open.recorded_gaps), [
        { from: '2026-09-25', to: '2026-09-27', reason: 'before_activation', pending: null },
        { from: '2026-09-30', to: '2026-09-30', reason: 'not_yet_authoritative', pending: 1 },
        { from: '2026-10-02', to: '2026-10-02', reason: 'not_yet_authoritative', pending: 1 },
    ]);
    assert.equal(open.activated_on, '2026-09-28');
    assert.deepEqual([open.total, open.totals.excluded.not_yet_authoritative], [2, 1], 'B-25 and B-O2 are candidates; B-30 still waits');

    /* The month end is reported, and nothing but a later full sync of the
       closed month can settle it. */
    assert.deepEqual(await uncoveredMonthEnd(at('2026-10-12')), { month: '2026-09', last_day: '2026-09-30' });
    assert.equal(await uncoveredMonthEnd(at('2026-10-01')), null, 'on the 1st the midnight sync itself covers the month end');
    /* A backfill of an unsettled day keeps its gap open; the 2 Oct gap is settled. */
    const early = await backfillThankYou({ user: admin, from: '2026-09-30', to: '2026-10-02', requestKey: 'month-end-backfill-early', expectedCandidateCount: 1 }, at('2026-10-12'));
    assert.deepEqual([early.inserted, early.not_yet_authoritative], [1, 1]);
    assert.deepEqual(early.resolved_gaps, [{ from: '2026-10-02', to: '2026-10-02', reason: 'not_yet_authoritative' }]);
    /* The cron's month-end repair re-syncs September in full on 12 Oct. */
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at)
        VALUES ('2026-09', NULL, 'month', $1, 'success', '2026-10-12T00:04:00+05:30', '2026-10-12T00:07:00+05:30')`, [MONTH_END_RESYNC_SOURCE]);
    assert.equal(await uncoveredMonthEnd(at('2026-10-12')), null);
    const settle = await previewThankYou({ user: admin, from: '2026-09-25', to: '2026-09-30' }, at('2026-10-12'));
    assert.deepEqual(settle.rows.map((row) => row.source_ref), ['2026/7/B-25', '2026/7/B-30']);
    const settled = await backfillThankYou({ user: admin, from: '2026-09-25', to: '2026-09-30', requestKey: 'month-end-backfill-final', expectedCandidateCount: settle.total }, at('2026-10-12'));
    assert.equal(settled.inserted, 2);
    assert.deepEqual(settled.resolved_gaps.map(({ from, to }) => [from, to]), [['2026-09-25', '2026-09-27'], ['2026-09-30', '2026-09-30']]);
    assert.deepEqual((await previewThankYou({ user: admin }, at('2026-10-12'))).recorded_gaps, []);
    assert.deepEqual((await db.query('SELECT source_ref FROM crm.customer_tasks ORDER BY source_ref')).rows.map((row) => row.source_ref),
        ['2026/7/B-25', '2026/7/B-28', '2026/7/B-30', '2026/7/B-O2']);
}));

test('disposable PostgreSQL: the catch-up queues a missing return day before judging, so an unqueued outage never clears a flagged task', {
    skip: disposable.skip,
    timeout: 180000,
}, () => withDisposablePool(async (db) => {
    await freshFixture(db);
    /* The heal detectors judge "missing" against the database clock
       (CURRENT_DATE, a 30-day lookback, a 14-day activity window), so this
       case is dated from the database's today, not the fixed September days. */
    const today = (await db.query('SELECT CURRENT_DATE::text AS today')).rows[0].today;
    const purchaseDay = addDays(today, -5);
    const returnDay = addDays(today, -3);
    const run = { now: Date.now() };
    const fyOf = (ymd) => (Number(ymd.slice(5, 7)) >= 4 ? Number(ymd.slice(0, 4)) : Number(ymd.slice(0, 4)) - 1);
    const billRef = `${fyOf(purchaseDay)}/7/RT-1`;
    const reviewOf = async (sourceRef) => (await reviewEventsOf(db, sourceRef)).map(({ event_type: type, reason }) => [type, reason]);
    const flaggedReturn = [['source_review_required', REVIEW_REASONS.fully_returned]];

    /* Go-live on the purchase day, applied that morning. The midnight month
       sync covered the purchase day; the Kitty snapshot covered showroom 7. */
    await db.query(`INSERT INTO crm.system_flags (flag, note, applied_at)
        VALUES ($1, $2::text, ($3::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata')`, [GO_LIVE_FLAG, purchaseDay, purchaseDay]);
    await db.query(`INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status, started_at, finished_at)
        VALUES (to_char($1::date, 'YYYY-MM'), $1::date, 'month', 'midnight-cron', 'success',
            ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata', ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' + INTERVAL '2 minutes')`, [purchaseDay]);
    await db.query(`INSERT INTO kitty.scheme_customer_accounts VALUES ('KA-RT', 7, 'C6', 'K0900', $1::date, 123, TRUE)`, [purchaseDay]);
    await db.query(`INSERT INTO kitty.scheme_calling_branch_sync
        VALUES (7, 'covered', ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' + INTERVAL '5 minutes')`, [purchaseDay]);
    await insertLines(db, [line(purchaseDay, 7, 'RT-1', 1, 50000)]);
    await db.query(`INSERT INTO payments.docs (unique_bill_id, _branch_id, invoice_no, invoice_date, customer_id, unique_customer_id)
        VALUES ($1, 7, 'RT-1', $2::date, 'C1', '7/C1')`, [billRef, purchaseDay]);
    await refreshCells(db);
    const generated = await generateThankYouTasks({ from: purchaseDay, to: purchaseDay }, run);
    assert.deepEqual([generated.inserted, generated.by_source], [2, { sale: 1, kitty_account: 1 }]);

    /* The bill is fully returned on the return day; two peer showrooms trade
       that day too. The reconciler flags the task. */
    await insertLines(db, [
        line(returnDay, 7, 'RT-1', -1, -50000), line(returnDay, 7, 'RT-2', 1, 8000),
        line(returnDay, 8, 'PEER-8', 1, 6000), line(returnDay, 9, 'PEER-9', 1, 7000),
    ]);
    await refreshCells(db);
    assert.deepEqual(await reconcileThankYouTasks(run), { checked: 2, flagged: 1, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 0 });
    assert.deepEqual(await reviewOf(billRef), flaggedReturn);

    /* The SP then omits showroom TST for the return day: the day sync drops
       its lines (the return with them) and writes no completeness row, and
       the heal detector has not run yet. The bill now looks like a live
       purchase again. */
    await db.query('DELETE FROM sales.lines WHERE _branch_id = 7 AND sale_date = $1::date', [returnDay]);
    await refreshCells(db);
    assert.equal(await count(db, `SELECT COUNT(*) FROM sales.branch_day_sync WHERE sale_date = $1::date AND branch_code = 'TST'`, [returnDay]), 0);
    assert.equal(await count(db, 'SELECT COUNT(*) FROM sales.branch_day_sync WHERE sale_date = $1::date AND value_total > 0', [returnDay]), 2,
        'at least two peer showrooms have value on the return day');
    assert.equal(await count(db, 'SELECT COUNT(*) FROM sales.branch_heal_queue'), 0, 'nothing is queued yet');

    /* The catch-up runs both heal detectors first, so the missing return day
       is queued before the task is judged: it stays flagged and waits. */
    const caughtUp = await runThankYouCatchUp(run);
    assert.equal(caughtUp.status, 'generated');
    assert.equal(caughtUp.generation.inserted, 0);
    assert.deepEqual(caughtUp.source_check, { status: 'checked', sales: { queued: 1 }, payments: { queued: 0 } });
    assert.deepEqual(caughtUp.reconcile, { checked: 2, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 1 });
    assert.deepEqual(await reviewOf(billRef), flaggedReturn, 'no source_review_cleared event');
    assert.deepEqual((await db.query('SELECT sale_date::text AS sale_date, branch_code, status FROM sales.branch_heal_queue')).rows,
        [{ sale_date: returnDay, branch_code: 'TST', status: 'pending' }]);
    assert.deepEqual(await reviewOf('KA-RT'), [], 'the Kitty task is untouched');

    /* A detector that cannot run is not proof of completeness: every sale
       task waits, and Kitty tasks keep their own path (the account left the
       active source, so it is flagged). */
    await db.query('DELETE FROM sales.branch_heal_queue');
    await db.query(`CREATE FUNCTION sales.refuse_heal_queue() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic heal queue outage'; END $$`);
    await db.query('CREATE TRIGGER refuse_heal_queue BEFORE INSERT ON sales.branch_heal_queue FOR EACH STATEMENT EXECUTE FUNCTION sales.refuse_heal_queue()');
    await db.query(`UPDATE kitty.scheme_customer_accounts SET seen_now = FALSE WHERE source_record_key = 'KA-RT'`);
    const blind = await runThankYouCatchUp(run);
    assert.equal(blind.source_check.status, 'failed');
    assert.match(blind.source_check.sales.error, /synthetic heal queue outage/);
    assert.deepEqual(blind.source_check.payments, { queued: 0 });
    assert.deepEqual(blind.reconcile, { checked: 2, flagged: 1, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 1 });
    assert.deepEqual(await reviewOf(billRef), flaggedReturn, 'still no source_review_cleared event');
    assert.deepEqual(await reviewOf('KA-RT'), [['source_review_required', REVIEW_REASONS.kitty_account_missing]]);
    assert.equal(await count(db, 'SELECT COUNT(*) FROM sales.branch_heal_queue'), 0);
    const states = (await db.query('SELECT task_state, assigned_employee_id FROM crm.customer_tasks ORDER BY id')).rows;
    assert.deepEqual(states, [{ task_state: 'assigned', assigned_employee_id: 21 }, { task_state: 'assigned', assigned_employee_id: 21 }],
        'review never changes task state or assignee');
}));
