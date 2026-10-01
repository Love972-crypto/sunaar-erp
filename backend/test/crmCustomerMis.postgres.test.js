import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { list as celebrationsList } from '../src/services/celebrations.service.js';
import {
    buildCustomerMisQuery, customerMis, customerMisBills, customerMisBreakdown, customerMisKitty, customerMisUnlinkedBills,
} from '../src/services/crmCustomerMis.service.js';
import { directoryOptions, mobileLast10Sql } from '../src/services/crmCustomer.service.js';
import { resetLinkOverrideCache } from '../src/services/crmLinkOverrides.service.js';
import { OCCASION_YEAR_UNKNOWN_MAX, occasionYearKnown } from '../src/services/crmInsights.service.js';
import {
    calendarMonthsBefore, configuredHistoryStartSql, observedAndQualifiedCtes, purchaseHistoryCtesForRoster,
} from '../src/services/customerPurchaseHistory.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

// Guard: an empty loopback sunaar_mis_test_* database named by CUSTOMER_MIS_TEST_URL.
const disposable = await requireDisposableUrl('CUSTOMER_MIS_TEST_URL', /^sunaar_mis_test_[a-z0-9_]+$/);
const firstWord = (sql) => String(sql).trim().split(/\s+/)[0];
const withoutClosure = (report) => ({
    ...report,
    rows: report.rows.map(({ branch_closed: _closed, ...row }) => row),
    showrooms: report.showrooms.map(({ closed: _closed, ...row }) => row),
});
/* new + existing + unknown-linked + unlinked, each null when its group is empty. */
const reconciled = (summary) => ['new_net', 'existing_net', 'unknown_linked_net', 'unlinked_net']
    .reduce((total, key) => total + Number(summary[key] ?? 0), 0);
const withHistoryStart = async (value, work) => {
    const original = process.env.SALES_HISTORY_START;
    if (value === undefined) delete process.env.SALES_HISTORY_START;
    else process.env.SALES_HISTORY_START = value;
    try { return await work(); } finally {
        if (original === undefined) delete process.env.SALES_HISTORY_START;
        else process.env.SALES_HISTORY_START = original;
    }
};

test('OQ-14 definitions: new within available history, never purchased and placeholder occasion years are explicit rules', () => {
    const { sql } = buildCustomerMisQuery({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30' });
    // No history-length rule: a linked bill is new when its customer's first qualifying purchase falls in the period.
    assert.match(sql, /CASE WHEN b\.link_state='direct' AND h\.first_observed_purchase BETWEEN \$1::date AND \$2::date THEN 'new'/);
    assert.doesNotMatch(sql, /first_observed_purchase\s*<=?\s*\$1::date\s*-|interval '\d+ months?'/i, 'no N-month history requirement');
    assert.match(sql, /r\.active_since AS history_since/);
    // The roster CTE reaches payment documents by base columns, with the computed key only as a check.
    const roster = purchaseHistoryCtesForRoster({ asOfParam: '$2' });
    assert.match(roster, /p\._branch_id=s\.branch_id AND p\.invoice_no=s\.invoice_no\s+AND p\.bill_fy_year=s\.bill_fy_year AND p\.unique_bill_id=s\.unique_bill_id/);
    assert.ok(roster.includes(observedAndQualifiedCtes()), 'the shared link and qualification text is exported unchanged');
    // SALES_HISTORY_START is inlined only as a validated DATE literal.
    assert.equal(configuredHistoryStartSql({ configured: '2022-04-01' }), "DATE '2022-04-01'");
    for (const configured of [null, '', '2022-02-30', "2022-04-01'; DROP TABLE x; --"]) {
        assert.equal(configuredHistoryStartSql({ configured }), 'NULL::date', String(configured));
    }
    assert.equal(calendarMonthsBefore('2024-06-01', 40), '2021-02-01');
    // Placeholder occasion years (C360-25): 1900 and earlier keep day and month but no year.
    assert.equal(OCCASION_YEAR_UNKNOWN_MAX, 1900);
    assert.equal(occasionYearKnown('1900-08-15'), false);
    assert.equal(occasionYearKnown('1899-12-31'), false);
    assert.equal(occasionYearKnown('1985-08-15'), true);
    assert.equal(occasionYearKnown('1901-01-01'), true);
    assert.equal(occasionYearKnown(null), null, '01-Jan-1900 is already stored as no date (crmStorage)');
});

test('crm-schema.sql: each contact CHECK probe copy is identical to the copy it applies, and the mobile index matches the search expression', async () => {
    const sql = await readFile(new URL('../db/crm-schema.sql', import.meta.url), 'utf8');
    const squash = (text) => text.replace(/\s+/g, ' ').trim();
    const probeStart = sql.indexOf('CREATE TEMP TABLE pg_temp.crm_contact_restriction_probe');
    assert.ok(probeStart > 0, 'the probe table is defined');
    const probe = sql.slice(probeStart, sql.indexOf('\n    );', probeStart));
    for (const name of ['customers_contact_restriction_check', 'customers_contact_restriction_source_check', 'customers_contact_restriction_shape']) {
        const start = probe.indexOf(`CONSTRAINT ${name}\n`);
        assert.ok(start >= 0, `${name} is on the probe table`);
        const next = probe.indexOf('\n        CONSTRAINT ', start + 1);
        const probeCopy = squash(probe.slice(start, next < 0 ? undefined : next)).replace(/,$/, '');
        const addStart = sql.indexOf(`ADD CONSTRAINT ${name}\n`);
        assert.ok(addStart > probeStart, `${name} has its static DROP + ADD`);
        const appliedCopy = squash(sql.slice(addStart + 'ADD '.length, sql.indexOf(';\n    END IF;', addStart)));
        assert.equal(probeCopy, appliedCopy, `${name}: the probe decides skips, the ADD is the rule; they must match`);
        assert.match(sql, new RegExp(`IF pg_temp\\.crm_contact_check_differs\\('${name}'\\) THEN\\s+ALTER TABLE crm\\.customers DROP CONSTRAINT IF EXISTS ${name};`));
    }
    // The index expression is mobileLast10Sql verbatim, so mobile search and the shared-mobile count can use it.
    assert.ok(sql.includes(`CREATE INDEX IF NOT EXISTS idx_customers_mobile_last10\n    ON crm.customers ((${mobileLast10Sql('mobile')}));`));
});

test('MIS roster CTE is a historical join that flags closed showrooms before applying the requested showroom scope', () => {
    const { sql, params } = buildCustomerMisQuery({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: '12,7' });
    const roster = sql.match(/WITH roster AS \(([\s\S]*?)\), source_bills AS/)?.[1];
    assert.ok(roster, 'roster CTE is present');
    // Owner decision 14-Sep-2026: past-period results keep a deactivated showroom, labelled closed.
    assert.match(roster, /HISTORICAL join/);
    assert.match(roster, /\(is_active IS NOT TRUE\) AS closed FROM core\.v_active_branches\s+WHERE cardinality\(\$3::int\[\]\)=0 OR id=ANY\(\$3::int\[\]\)/);
    assert.doesNotMatch(roster.replace(/--.*$/gm, ''), /is_active\s*=\s*TRUE/i);
    assert.deepEqual(params[2], [12, 7]);
    // Bills and customers are reached only through that roster.
    assert.match(sql, /FROM sales\.v_transactions s JOIN roster r ON r\.id=s\._branch_id/);
    assert.match(sql, /FROM crm\.customers c JOIN roster r ON r\.id=c\.branch_id/);
    assert.match(sql, /r\.closed AS branch_closed/);
});

test('disposable PostgreSQL reconciles duplicate receipts, returns, unknown buyers and unlinked invoices', {
    skip: disposable.skip,
    timeout: 60000,
}, async (t) => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalTimezone = process.env.TZ;
    const statements = [];
    const executed = [];                                            // full SQL, for shape assertions
    try {
        // Exercise a host timezone ahead of India: DATE is not an instant.
        process.env.TZ = 'Pacific/Auckland';
        const calendarProbe = await db.query("SELECT DATE '2024-01-01' AS calendar, TIMESTAMPTZ '2024-01-01 06:30:00+00' AS instant");
        assert.equal(calendarProbe.rows[0].calendar.getFullYear(), 2024);
        assert.equal(calendarProbe.rows[0].calendar.toISOString().slice(0, 10), '2023-12-31');
        assert.equal(JSON.parse(JSON.stringify(calendarProbe.rows[0])).instant, '2024-01-01T06:30:00.000Z');
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA crm; CREATE SCHEMA sales; CREATE SCHEMA payments;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            -- created_date, the occasion columns and the W9-02 contact_restriction columns are appended after the
            -- first five, so the positional inserts below still fill id, branch, code, key and name.
            CREATE TABLE crm.customers(id BIGINT PRIMARY KEY,branch_id INTEGER,cust_id TEXT,unique_customer_id TEXT,name TEXT,
                created_date DATE,mobile TEXT,rso_emp_code INTEGER,rso_name TEXT,rso_name_raw TEXT,
                birthday DATE,anniversary DATE,corrected_birthday DATE,corrected_anniversary DATE,
                contact_restriction TEXT NOT NULL DEFAULT 'unknown',contact_restriction_reason TEXT,contact_restriction_source TEXT,
                contact_restriction_updated_at TIMESTAMPTZ,contact_restriction_updated_by_type TEXT,
                contact_restriction_updated_by_id INTEGER,contact_restriction_updated_by_name TEXT);
            CREATE SCHEMA kitty;
            -- _main_category and rso_name are appended, so the positional inserts below still fill the first six columns.
            CREATE TABLE sales.transactions(unique_bill_id TEXT,_branch_id INTEGER,invno TEXT,sale_date DATE,qty INTEGER,finalsalepricewithtax NUMERIC,
                _main_category TEXT,rso_name TEXT);
            -- Production views expose the bill key's parts as base columns (bill_fy_year, _branch_id,
            -- invoice_no); the purchase-history CTE joins payments on them.
            CREATE VIEW sales.v_transactions AS SELECT t.*,split_part(t.unique_bill_id,'/',1)::int AS bill_fy_year FROM sales.transactions t;
            CREATE TABLE payments.collections(unique_bill_id TEXT,unique_customer_id TEXT,customer_id TEXT,invoice_date DATE);
            CREATE VIEW payments.v_collections AS SELECT c.*,split_part(c.unique_bill_id,'/',2)::int AS _branch_id,
                substr(c.unique_bill_id,length(split_part(c.unique_bill_id,'/',1))+length(split_part(c.unique_bill_id,'/',2))+3) AS invoice_no,
                split_part(c.unique_bill_id,'/',1)::int AS bill_fy_year FROM payments.collections c;
            CREATE TABLE sales.branch_heal_queue(sale_date DATE NOT NULL,branch_code TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE payments.bill_net(unique_bill_id TEXT PRIMARY KEY,net_app NUMERIC,net_cash NUMERIC,net_cc NUMERIC,net_cheque NUMERIC,
                net_cn NUMERIC,net_credit NUMERIC,net_neft NUMERIC,net_upi NUMERIC,net_adv NUMERIC,net_bok NUMERIC,net_coa NUMERIC,
                net_gep NUMERIC,net_grn NUMERIC,net_ibt NUMERIC,net_sep NUMERIC,net_sls NUMERIC);
            CREATE VIEW payments.v_bill_net AS SELECT * FROM payments.bill_net;
            CREATE TABLE kitty.scheme_customer_accounts(source_record_key TEXT PRIMARY KEY,_branch_id INTEGER,customer_id TEXT,
                rso_name TEXT,rso_emp_code INTEGER,enrollment_date DATE,maturity_date DATE,account_close_date DATE,
                group_status TEXT,pending_installments INTEGER,seen_now BOOLEAN NOT NULL DEFAULT TRUE);
            INSERT INTO core.branches VALUES(7,'TEST','Test showroom',TRUE,'2020-01-01'),(9,'NEW','Registered showroom',TRUE,NULL),(10,'LATER','Future opening',TRUE,'2025-01-01'),(11,'EMPTY','No records showroom',TRUE,'2020-01-01');
            INSERT INTO crm.customers VALUES(50,7,'0012','7/0012','Existing synthetic'),(51,7,'0013','7/0013','First-observed synthetic'),(52,7,'0014','7/0014','Unknown synthetic');
            INSERT INTO sales.transactions VALUES
                ('2023/7/O',7,'O','2023-06-02',1,200),
                ('2024/7/A',7,'A','2024-06-05',1,100),('2024/7/A',7,'A','2024-06-05',1,50),('2024/7/A',7,'A','2024-06-06',-1,-25),
                ('2024/7/B',7,'B','2024-06-10',1,90),('2024/7/C',7,'C','2024-06-12',1,75),('2024/7/D',7,'D','2024-06-20',1,40),
                ('2024/7/E',7,'E','2024-06-21',1,100),('2024/7/E',7,'E','2024-06-21',-1,-100),
                ('2024/7/F',7,'F','2024-06-22',-1,-20),('2024/7/G',7,'G','2024-06-23',1,NULL),
                ('2024/7/H',7,'H','2024-06-24',1,30),('2024/7/H',7,'H','2024-07-03',-1,-30),
                ('2024/7/I',7,'I','2024-06-25',1,0),('2024/9/P',9,'P','2024-06-25',1,100);
            INSERT INTO payments.collections VALUES
                ('2023/7/O','7/0012','0012','2023-06-02'),
                ('2024/7/A','7/0012','0012','2024-06-05'),('2024/7/A','7/0012','0012','2024-06-05'),
                ('2024/7/B','7/0013','0013','2024-06-10'),
                ('2024/7/C','7/0012','0012','2024-06-12'),('2024/7/C','7/0013','0013','2024-06-12'),
                ('2024/7/H','7/0012','0012','2024-06-24');`);
        /* U202/U205: the approved link-override storage, as production has
           it; it stays empty until the last subtest. */
        await db.query(await readFile(new URL('../db/migrations/2026_09_21_customer_link_overrides.sql', import.meta.url), 'utf8'));
        resetLinkOverrideCache();
        pool.query = db.query.bind(db);
        // Spy on the transaction client so the statement count is measured on real SQL.
        pool.connect = async () => {
            const client = await db.connect();
            return {
                query: (sql, params) => { statements.push(firstWord(sql)); executed.push(String(sql)); return client.query(sql, params); },
                release: (error) => client.release(error),
            };
        };
        const scope = { user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30' };
        const report = await withHistoryStart(undefined, () => customerMis(scope));
        assert.deepEqual(statements, ['BEGIN', 'WITH', 'COMMIT'], 'customerMis issues exactly one data statement between BEGIN and COMMIT');
        assert.equal(report.coverage.link_overrides, 'ok');
        assert.deepEqual([report.summary.manually_linked_bills, report.summary.manually_unlinked_bills], [0, 0], 'no override yet: observed zeros');
        assert.equal(report.summary.eligible_bills, 5);
        assert.equal(report.summary.purchasing_customers, 2);
        assert.equal(report.summary.repeat_customers, 1);
        assert.equal(Number(report.summary.net_amount), 360);
        assert.equal(Number(report.summary.gross_amount), 385);
        assert.equal(Number(report.summary.return_amount), 25);
        assert.equal(Number(report.summary.existing_net), 155);
        // OQ-14: 0013's first qualifying purchase in all available data is in the period, so B is new.
        assert.equal(Number(report.summary.new_net), 90);
        assert.equal(report.summary.new_customers, 1);
        assert.equal(report.summary.new_bills, 1);
        assert.equal(report.summary.existing_customers, 1);
        assert.equal(report.summary.unknown_linked_net, null, 'no linked bill is left without a new/existing answer');
        assert.equal(Number(report.summary.unlinked_net), 115);
        assert.equal(reconciled(report.summary), Number(report.summary.net_amount), '90 new + 155 existing + 115 unlinked = 360');
        assert.equal(report.summary.unlinked_bills, 1);
        assert.equal(report.summary.ambiguous_bills, 1);
        assert.equal(report.summary.verified_new_customers, null, 'new to the business stays unavailable');
        assert.equal(report.summary.history_start, '2020-01-01', 'the earliest trading showroom opening in scope');
        assert.equal(report.summary.history_start_latest, '2020-01-01', 'LATER (2025) had not opened by the end date');
        assert.equal(report.coverage.true_new_classification, 'new_within_available_history');
        assert.equal(report.coverage.new_definition, 'first_qualifying_purchase_in_all_available_history');
        assert.equal(report.coverage.sales_history_start_state, 'not_configured');
        assert.equal(typeof report.summary.net_amount, 'string', 'money stays NUMERIC text');
        assert.equal(report.rows.find((row) => row.customer_code === '0012').cohort, 'existing');
        assert.equal(report.rows.find((row) => row.customer_code === '0013').cohort, 'first_observed');
        assert.equal(report.rows.find((row) => row.customer_code === '0014').recency, 'unknown');
        // Without SALES_HISTORY_START nobody can be called "never purchased".
        assert.equal(report.rows.find((row) => row.customer_code === '0014').inactivity_bucket, 'history_unknown');
        assert.equal(report.rows.find((row) => row.customer_code === '0012').inactivity_bucket, 'within_3');
        assert.equal(report.rows.find((row) => row.customer_code === '0012').history_since, '2020-01-01');
        assert.deepEqual([report.summary.never_purchased_customers, report.summary.history_unknown_customers], [0, 1]);
        assert.equal(report.rows.find((row) => row.customer_code === '0012').period_net, '155');
        assert.equal(report.showrooms.length, 4);
        assert.equal(report.showrooms.every((row) => row.closed === false), true);
        assert.equal(report.showrooms.find((row) => row.branch_id === 9).coverage_state, 'registered_not_trading');
        assert.equal(report.showrooms.find((row) => row.branch_id === 10).coverage_state, 'not_yet_trading');
        assert.equal(report.showrooms.find((row) => row.branch_id === 11).net_amount, null);
        const wireReport = JSON.parse(JSON.stringify(report));
        assert.equal(wireReport.rows.find((row) => row.customer_code === '0012').first_observed_purchase, '2023-06-02');
        assert.equal(wireReport.rows.find((row) => row.customer_code === '0012').last_observed_purchase, '2024-06-24');
        assert.equal(wireReport.rows.find((row) => row.customer_code === '0014').last_observed_purchase, null);
        assert.equal(wireReport.showrooms.find((row) => row.branch_id === 7).active_since, '2020-01-01');
        assert.equal(wireReport.showrooms.find((row) => row.branch_id === 9).active_since, null);
        const options = JSON.parse(JSON.stringify(await directoryOptions({ user: scope.user })));
        assert.equal(options.showrooms.find((row) => row.branch_id === 10).active_since, '2025-01-01');

        statements.length = 0;
        const bills = await customerMisBills({ ...scope, customerId: '7/0012' });
        assert.deepEqual(statements, ['BEGIN', 'WITH', 'COMMIT'], 'bill drilldown folds count and rows into one statement');
        assert.equal(bills.total, 2);
        assert.equal(bills.rows.reduce((total, row) => total + Number(row.net_amount), 0), 155);
        const wireBills = JSON.parse(JSON.stringify(bills));
        assert.equal(wireBills.rows.find((row) => row.invoice_no === 'A').purchase_date, '2024-06-05');
        assert.equal(wireBills.rows.find((row) => row.invoice_no === 'A').last_movement, '2024-06-06');
        // C also carries 0013 (ambiguous), so 7/0012's eligible bills are H then A, newest first.
        assert.deepEqual(bills.rows.map((row) => row.invoice_no), ['H', 'A']);

        const beyond = await customerMis({ ...scope, page: 99 });
        assert.equal(beyond.page, 1, 'a page beyond the last one clamps to the last page');
        assert.equal(beyond.total, 3);
        assert.equal(beyond.rows.length, 3);
        const filtered = await customerMis({ ...scope, cohort: 'first_observed' });
        assert.equal(Number(filtered.summary.net_amount), 90);
        assert.equal(filtered.coverage.unlinked_in_scope, false);

        // Seeded inside the subtest that asserts on it, so it cannot pass vacuously.
        await t.test('a showroom deactivated after trading keeps its past-period customers, bills and totals, labelled closed', async () => {
            await db.query(`INSERT INTO core.branches VALUES(12,'CLOSED','Closing showroom',TRUE,'2020-01-01');
                INSERT INTO crm.customers VALUES(53,12,'0015','12/0015','Closing showroom synthetic');
                INSERT INTO sales.transactions VALUES('2024/12/Z',12,'Z','2024-06-15',1,500);
                INSERT INTO payments.collections VALUES('2024/12/Z','12/0015','0015','2024-06-15');`);
            const whileOpen = await customerMis(scope);
            const openBills = await customerMisBills({ ...scope, customerId: '12/0015' });
            assert.equal(whileOpen.summary.eligible_bills, 6);
            assert.equal(Number(whileOpen.summary.net_amount), 860);
            assert.equal(openBills.total, 1);

            await db.query('UPDATE core.branches SET is_active=FALSE WHERE id=12');
            // Production-shaped roster: the view still exposes the closed showroom.
            assert.deepEqual((await db.query('SELECT id,is_active FROM core.v_active_branches WHERE id=12')).rows, [{ id: 12, is_active: false }]);

            const afterClosure = await customerMis(scope);
            assert.deepEqual(withoutClosure(afterClosure), withoutClosure(whileOpen), 'historical customers, bills and totals do not change');
            assert.equal(whileOpen.showrooms.find((row) => row.branch_id === 12).closed, false);
            assert.deepEqual(afterClosure.showrooms.filter((row) => row.closed).map((row) => row.branch_id), [12]);
            const closedRow = afterClosure.showrooms.find((row) => row.branch_id === 12);
            assert.equal(closedRow.coverage_state, 'observed_source');
            assert.equal(Number(closedRow.net_amount), 500);
            assert.equal(afterClosure.rows.find((row) => row.unique_customer_id === '12/0015').branch_closed, true);
            assert.equal(afterClosure.summary.eligible_bills, 6);
            assert.equal(Number(afterClosure.summary.new_net), 590, 'B 90 + the closed showroom customer Z 500, both new within available history');
            assert.equal(reconciled(afterClosure.summary), 860);
            assert.deepEqual(await customerMisBills({ ...scope, customerId: '12/0015' }), openBills);

            // A report scoped to the closed showroom still returns its history, labelled.
            const requested = await customerMis({ ...scope, branchIds: [12] });
            assert.deepEqual(requested.showrooms.map((row) => [row.branch_id, row.closed]), [[12, true]]);
            assert.equal(requested.total, 1);
            assert.equal(requested.summary.eligible_bills, 1);
            // Selectors exclude it.
            const closedOptions = await directoryOptions({ user: scope.user });
            assert.equal(closedOptions.showrooms.some((row) => row.branch_id === 12), false);
        });

        /* W6-01. Its own showroom, so the breakdowns, the Kitty counts and the
           unlinked drill are read in isolation from the reconciliation fixture
           above and cannot silently depend on it. */
        await t.test('breakdowns keep bill grain, Kitty counts stay account states and the unlinked drill matches the reconciliation', async () => {
            await db.query(`INSERT INTO core.branches VALUES(20,'CATS','Breakdown showroom',TRUE,'2020-01-01');
                INSERT INTO crm.customers VALUES(60,20,'0020','20/0020','Breakdown synthetic'),(61,20,'0021','20/0021','Second breakdown synthetic');
                INSERT INTO sales.transactions VALUES
                    -- One bill, three lines, two categories and one RSO: gold 100 less a 20 return, diamond 60.
                    ('2024/20/M',20,'M','2024-06-10',1,100,'gold-plain','ASHA-11'),
                    ('2024/20/M',20,'M','2024-06-10',1,60,'diamond-jewellery','ASHA-11'),
                    ('2024/20/M',20,'M','2024-06-11',-1,-20,'gold-plain','ASHA-11'),
                    -- A later bill of the same customer: a repeat.
                    ('2024/20/N',20,'N','2024-06-20',1,30,'gold-plain','BINA-12'),
                    -- No payment document at all: unlinked.
                    ('2024/20/U',20,'U','2024-06-21',1,50,'pjws','ASHA-11'),
                    -- Two different customers on its documents: ambiguous.
                    ('2024/20/A2',20,'A2','2024-06-22',1,70,NULL,NULL);
                INSERT INTO payments.collections VALUES
                    ('2024/20/M','20/0020','0020','2024-06-10'),
                    ('2024/20/N','20/0020','0020','2024-06-20'),
                    ('2024/20/A2','20/0020','0020','2024-06-22'),
                    ('2024/20/A2','20/0021','0021','2024-06-22');
                -- Only the multi-line bill has payment-mode movements recorded.
                INSERT INTO payments.bill_net(unique_bill_id,net_cash,net_upi) VALUES ('2024/20/M',100,40);
                INSERT INTO kitty.scheme_customer_accounts
                    (source_record_key,_branch_id,customer_id,rso_name,rso_emp_code,enrollment_date,maturity_date,account_close_date,group_status,pending_installments,seen_now) VALUES
                    ('20/0020/G1/A1',20,'0020','ASHA',11,'2024-06-05','2024-07-10',NULL,'ACTIVE',2,TRUE),
                    ('20/0020/G2/A2',20,'0020','ASHA',11,'2023-01-05','2026-01-10',NULL,'ACTIVE',0,TRUE),
                    ('20/0021/G3/A3',20,'0021','BINA',12,'2023-02-05',NULL,'2024-06-18','CLOSED',0,TRUE),
                    ('20/0021/G4/A4',20,'0021','BINA',12,'2023-03-05','2026-01-10',NULL,'ACTIVE',3,FALSE);`);
            const branch = { user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [20] };
            const report = await customerMis(branch);
            assert.equal(report.summary.eligible_bills, 4);
            assert.equal(Number(report.summary.net_amount), 290, 'M 140 + N 30 + U 50 + A2 70');
            assert.equal(report.summary.unlinked_bills, 1);
            assert.equal(report.summary.ambiguous_bills, 1);

            /* Category: the lines are grouped per bill before they are grouped
               by category, so a multi-category bill splits without fanning out
               and the parts add back to the bill's own net. */
            const category = await customerMisBreakdown({ ...branch, dimension: 'category' });
            const catNet = Object.fromEntries(category.rows.map((row) => [row.key, Number(row.net_amount)]));
            assert.deepEqual(catNet, { 'gold-plain': 110, 'diamond-jewellery': 60, pjws: 50, others: 70 });
            assert.equal(Object.values(catNet).reduce((total, value) => total + value, 0), Number(report.summary.net_amount));
            const gold = category.rows.find((row) => row.key === 'gold-plain');
            assert.deepEqual([Number(gold.gross_amount), Number(gold.return_amount)], [130, 20]);
            assert.equal(gold.bill_count, 2, 'the bill is counted once per category, never once per line');
            /* The grouped line pass is bounded by the bills already in scope,
               not by every showroom's whole history: one grouped pass and a
               hash semi-join, never a per-row LATERAL over v_transactions. */
            const categorySql = executed.filter((sql) => sql.trimStart().startsWith('WITH')).at(-1);
            assert.match(categorySql, /bill_lines AS \(/);
            assert.match(categorySql, /AND s\.unique_bill_id IN \(SELECT unique_bill_id FROM scoped_period_bills\)/);

            /* Payment modes join one v_bill_net row per bill: a three-line bill
               must not multiply its cash figure by three. */
            const modes = await customerMisBreakdown({ ...branch, dimension: 'payment_mode' });
            const byMode = Object.fromEntries(modes.rows.map((row) => [row.key, row]));
            assert.equal(Number(byMode.cash.net_amount), 100, 'cash is not multiplied by the line count');
            assert.equal(Number(byMode.upi.net_amount), 40);
            assert.equal(byMode.cash.bill_count, 1);
            assert.equal(byMode.cash.coverage, true);
            assert.equal(modes.bills_matched, 1);
            assert.equal(modes.eligible_bills, 4, 'the match rate is read against the eligible bills of the scope');
            /* An ungrouped aggregate always returns a row, so a mode nothing
               was recorded for must report no coverage instead of a zero. */
            assert.deepEqual([byMode.cheque.coverage, byMode.cheque.net_amount, byMode.cheque.bill_count], [false, null, null]);
            assert.match(modes.basis.payment_mode, /not receipts/);

            /* First observed versus repeat, over the directly linked bills. */
            const types = Object.fromEntries(category.bill_types.map((row) => [row.bill_type, Number(row.net_amount)]));
            assert.deepEqual(types, { first_observed_bill: 140, repeat_bill: 30 });
            const linkedNet = Number(report.summary.new_net || 0) + Number(report.summary.existing_net || 0)
                + Number(report.summary.unknown_linked_net || 0);
            assert.equal(types.first_observed_bill + types.repeat_bill, linkedNet, 'first + repeat equals the linked net');
            assert.equal(Number(report.summary.new_net), 170, '0020 first bought in this period: M 140 and N 30 are both new');
            assert.equal(linkedNet + Number(report.summary.unlinked_net), Number(report.summary.net_amount));

            const salesperson = await customerMisBreakdown({ ...branch, dimension: 'salesperson' });
            const byRso = Object.fromEntries(salesperson.rows.map((row) => [row.key, Number(row.net_amount)]));
            assert.deepEqual(byRso, { 'ASHA-11': 190, 'BINA-12': 30, 'Not recorded': 70 }, 'a bill splits across RSOs by line value only');

            const showroom = await customerMisBreakdown({ ...branch, dimension: 'showroom' });
            assert.deepEqual(showroom.rows.map((row) => [row.key, Number(row.net_amount)]), [['CATS', 290]]);
            assert.deepEqual(category.returns_trend.map((row) => [row.month, Number(row.return_amount)]), [['2024-06', 20]]);

            /* The drill behind the reconciliation row lists exactly the bills
               the summary counted as unlinked plus ambiguous. */
            const unlinked = await customerMisUnlinkedBills(branch);
            assert.equal(unlinked.total, report.summary.unlinked_bills + report.summary.ambiguous_bills);
            assert.deepEqual(unlinked.rows.map((row) => row.link_state).sort(), ['ambiguous', 'unlinked']);
            assert.equal(Number(unlinked.summary.net_amount), 120);
            assert.equal(unlinked.basis.in_scope, true);
            assert.equal(unlinked.perPage, PAGINATION_PAGE_SIZE);

            /* Kitty counts are account states, and the ledger figures stay null. */
            const kitty = await customerMisKitty(branch);
            assert.equal(kitty.summary.accounts_opened, 1, 'only A1 enrolled inside the period');
            assert.equal(kitty.summary.active_now, 2, 'A4 is not seen_now, A3 is closed');
            assert.equal(kitty.summary.with_pending_installments, 1, 'A4 has pending installments but is not seen_now');
            assert.equal(kitty.summary.maturing_next_30_days, 1, 'A1 matures 10-Jul, inside 30 days of 30-Jun');
            assert.equal(kitty.summary.closed_in_period, 1);
            assert.deepEqual([kitty.summary.collections, kitty.summary.redemption, kitty.summary.linked_sales], [null, null, null]);
            assert.equal(kitty.coverage.collections, 'ledger_unavailable');
            const kittyShowroom = kitty.showrooms.find((row) => row.branch_id === 20);
            assert.deepEqual([kittyShowroom.coverage, kittyShowroom.accounts_opened, kittyShowroom.closed_in_period], [true, 1, 1]);
            assert.deepEqual(kitty.rsos.map((row) => [row.rso_name, row.accounts_seen]).sort(), [['ASHA', 2], ['BINA', 2]]);
            assert.equal(kitty.summary.accounts_in_closed_showrooms, 0, 'while the showroom trades, none of its accounts are closed-showroom accounts');

            /* Present-tense Kitty counts keep a deactivated showroom's accounts
               (owner decision 14-Sep-2026, batch 7), so each one names how many
               of its accounts belong to a showroom that no longer trades. */
            await db.query('UPDATE core.branches SET is_active=FALSE WHERE id=20');
            const kittyAfterClosure = await customerMisKitty(branch);
            assert.equal(kittyAfterClosure.summary.active_now, kitty.summary.active_now, 'closing a showroom does not change the figure');
            assert.equal(kittyAfterClosure.summary.accounts_in_closed_showrooms, 4);
            assert.equal(kittyAfterClosure.summary.active_now_closed_showrooms, 2);
            assert.equal(kittyAfterClosure.summary.with_pending_installments_closed_showrooms, 1);
            assert.equal(kittyAfterClosure.summary.maturing_next_30_days_closed_showrooms, 1);
            assert.match(kittyAfterClosure.coverage.now_figures, /closed showrooms/);
            assert.equal(kittyAfterClosure.showrooms.find((row) => row.branch_id === 20).closed, true);
            await db.query('UPDATE core.branches SET is_active=TRUE WHERE id=20');

            /* Segment thresholds are customer-level, so identity-less bills
               leave the scope with them (CRM-24). */
            const repeat = await customerMis({ ...branch, minPeriodBills: 2 });
            assert.deepEqual(repeat.rows.map((row) => row.customer_code), ['0020'], 'only the customer with two period bills');
            assert.equal(repeat.coverage.unlinked_in_scope, false);
            assert.equal(repeat.summary.unlinked_bills, 0);
            assert.equal(Number(repeat.summary.net_amount), 170);
            assert.equal((await customerMisUnlinkedBills({ ...branch, minPeriodBills: 2 })).total, 0);
            assert.equal((await customerMis({ ...branch, minPeriodNet: '200' })).total, 0, '170 does not reach 200');
            assert.equal((await customerMis({ ...branch, minPeriodNet: '100' })).total, 1);
            for (const bad of [{ minPeriodBills: 0 }, { minPeriodBills: 'two' }, { minPeriodNet: '1e6' }, { minPeriodNet: '-5' }]) {
                await assert.rejects(customerMis({ ...branch, ...bad }), { status: 400 });
            }
            await assert.rejects(customerMisBreakdown({ ...branch, dimension: 'mobile' }), { status: 400 });

            /* U215: dimension=all answers the same four breakdowns in ONE
               data statement, one read-only snapshot. */
            const before = executed.length;
            const all = await customerMisBreakdown({ ...branch, dimension: 'all' });
            assert.equal(executed.slice(before).filter((sql) => sql.trimStart().startsWith('WITH')).length, 1, 'one data statement');
            assert.match(executed.slice(before).find((sql) => /REPEATABLE READ READ ONLY/.test(sql)) || '', /READ ONLY/);
            for (const [dimension, single] of [['category', category], ['payment_mode', modes], ['salesperson', salesperson], ['showroom', showroom]]) {
                assert.deepEqual(all.breakdowns[dimension].rows, single.rows, dimension);
                assert.equal(all.breakdowns[dimension].bills_matched, single.bills_matched, dimension);
            }
            assert.deepEqual(all.bill_types, category.bill_types);
            assert.deepEqual(all.returns_trend, category.returns_trend);
            assert.equal(all.eligible_bills, 4);
        });

        /* W10-03 acceptance (OQ-14). The plan's original rule needed N = 36
           months of prior history before a first purchase could count as new;
           the owner replaced it with NO history-length rule. So the 40-month
           showroom classifies new exactly as the N = 36 rule would, and the
           12-month showroom (which that rule called unknown) is also new —
           labelled "new within available history" with its history start. */
        await t.test('OQ-14: 40 and 12 months of history both classify a first purchase in the period as new; the reconciliation holds', async () => {
            const historyStart = calendarMonthsBefore('2024-06-01', 40);
            assert.equal(historyStart, '2021-02-01');
            await db.query(`INSERT INTO core.branches VALUES(30,'HIST','Forty-month showroom',TRUE,'${historyStart}'),(31,'SHORT','Twelve-month showroom',TRUE,'2023-06-01');
                INSERT INTO crm.customers(id,branch_id,cust_id,unique_customer_id,name,created_date) VALUES
                    (70,30,'0030','30/0030','First purchase in period','2024-05-20'),
                    (71,30,'0031','30/0031','Bought in 2022','2022-02-15'),
                    (74,30,'0034','30/0034','Bought the day before the period','2024-05-01'),
                    (75,30,'0035','30/0035','First bought on the first day','2024-05-01'),
                    (76,31,'0036','31/0036','Twelve-month showroom buyer','2024-06-01');
                INSERT INTO sales.transactions VALUES
                    ('2024/30/N1',30,'N1','2024-06-10',1,500),
                    ('2021/30/E0',30,'E0','2022-03-01',1,700),('2024/30/E1',30,'E1','2024-06-11',1,300),
                    ('2024/30/B0',30,'B0','2024-05-31',1,50),('2024/30/B1',30,'B1','2024-06-12',1,60),
                    ('2024/30/F1',30,'F1','2024-06-01',1,80),
                    ('2024/30/U1',30,'U1','2024-06-13',1,45),
                    ('2024/31/S1',31,'S1','2024-06-14',1,220);
                INSERT INTO payments.collections VALUES
                    ('2024/30/N1','30/0030','0030','2024-06-10'),
                    ('2021/30/E0','30/0031','0031','2022-03-01'),('2024/30/E1','30/0031','0031','2024-06-11'),
                    ('2024/30/B0','30/0034','0034','2024-05-31'),('2024/30/B1','30/0034','0034','2024-06-12'),
                    ('2024/30/F1','30/0035','0035','2024-06-01'),
                    ('2024/31/S1','31/0036','0036','2024-06-14');`);
            const forty = await customerMis({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [30] });
            const row = (code) => forty.rows.find((entry) => entry.customer_code === code);
            assert.equal(row('0030').cohort, 'first_observed', '40 months of history, first purchase in the period: new');
            assert.equal(row('0030').history_since, historyStart, 'labelled with the showroom history start');
            assert.equal(row('0031').cohort, 'existing', 'a 2022 purchase inside the available history makes a customer existing');
            assert.equal(row('0034').cohort, 'existing', 'boundary: a first purchase the day before the period is existing');
            assert.equal(row('0035').cohort, 'first_observed', 'boundary: a first purchase on the first day of the period is new');
            assert.equal(Number(forty.summary.new_net), 580, 'N1 500 + F1 80');
            assert.equal(forty.summary.new_customers, 2);
            assert.equal(Number(forty.summary.existing_net), 360, 'E1 300 + B1 60');
            assert.equal(Number(forty.summary.unlinked_net), 45, 'U1 has no payment document');
            assert.equal(forty.summary.unknown_linked_net, null);
            assert.equal(Number(forty.summary.net_amount), 985);
            assert.equal(reconciled(forty.summary), Number(forty.summary.net_amount), '580 + 360 + 45 = 985');
            assert.equal(forty.summary.history_start, historyStart);
            const drill = await customerMisBills({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [30], customerId: '30/0030' });
            assert.deepEqual(drill.rows.map((bill) => [bill.invoice_no, bill.reconciliation_cohort]), [['N1', 'new']]);

            const twelve = await customerMis({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [31] });
            assert.equal(twelve.rows[0].cohort, 'first_observed', 'no history-length rule: 12 months of history is still new within available history');
            assert.equal(twelve.rows[0].history_since, '2023-06-01');
            assert.equal(Number(twelve.summary.new_net), 220);
            assert.equal(reconciled(twelve.summary), Number(twelve.summary.net_amount));

            // Both showrooms together: the figures add up and the history start range is stated.
            const both = await customerMis({ user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [30, 31] });
            assert.equal(Number(both.summary.new_net), 800);
            assert.equal(reconciled(both.summary), Number(both.summary.net_amount));
            assert.deepEqual([both.summary.history_start, both.summary.history_start_latest], [historyStart, '2023-06-01']);
        });

        await t.test('never purchased needs a configured history start, a customer created after it and no unhealed sales gap', async () => {
            await db.query(`INSERT INTO crm.customers(id,branch_id,cust_id,unique_customer_id,name,created_date) VALUES
                (72,30,'0032','30/0032','Created after the history start','2023-01-10'),
                (73,30,'0033','30/0033','Created before the history start','2021-06-01'),
                (77,30,'0037','30/0037','Created date not recorded',NULL);`);
            const scope = { user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [30], cohort: 'unknown' };
            const bucketOf = (report, code) => report.rows.find((row) => row.customer_code === code)?.inactivity_bucket;

            const unset = await withHistoryStart(undefined, () => customerMis(scope));
            assert.deepEqual(['0032', '0033', '0037'].map((code) => bucketOf(unset, code)), ['history_unknown', 'history_unknown', 'history_unknown']);
            assert.ok(unset.rows.every((row) => row.recency === 'unknown'), 'the recency filter keeps meaning "no qualifying purchase"');
            assert.equal(unset.coverage.never_purchased, 'sales_history_start_not_configured');

            const configured = await withHistoryStart('2022-04-01', () => customerMis(scope));
            assert.equal(bucketOf(configured, '0032'), 'never_purchased', 'created 2023-01-10, after GREATEST(active_since 2021-02-01, 2022-04-01)');
            assert.equal(bucketOf(configured, '0033'), 'history_unknown', 'created before the history start');
            assert.equal(bucketOf(configured, '0037'), 'history_unknown', 'no created date');
            assert.deepEqual([configured.summary.never_purchased_customers, configured.summary.history_unknown_customers], [1, 2]);
            assert.equal(configured.coverage.sales_history_start, '2022-04-01');
            assert.equal(configured.coverage.never_purchased, 'configured_history_start_with_complete_heal_coverage');
            assert.equal(configured.coverage.never_purchased_filter, 'available');
            assert.equal(unset.coverage.never_purchased_filter, 'history_start_not_set');

            /* U214 (owner decision, 19-Sep-2026): "Never purchased" and "History
               unknown" are history-age filters over the same classification the
               rows and the no-purchase counts carry. */
            const byAge = (recency, start) => withHistoryStart(start, () => customerMis({ ...scope, cohort: 'all', recency }));
            const codes = (report) => report.rows.map((row) => row.customer_code).sort();
            const never = await byAge('never_purchased', '2022-04-01');
            assert.deepEqual(codes(never), ['0032'], 'configured start: only the customer created after it with complete coverage');
            assert.equal(never.total, 1);
            assert.deepEqual([never.summary.never_purchased_customers, never.summary.history_unknown_customers], [1, 0]);
            assert.equal(never.summary.eligible_bills, 0, 'a never-purchased customer carries no period bill');
            assert.equal(never.coverage.unlinked_in_scope, false, 'identity-less bills cannot match a customer filter');
            const unknownConfigured = await byAge('history_unknown', '2022-04-01');
            assert.deepEqual(codes(unknownConfigured), ['0033', '0037']);
            assert.deepEqual([unknownConfigured.summary.never_purchased_customers, unknownConfigured.summary.history_unknown_customers], [0, 2]);
            assert.deepEqual(codes(await byAge('unknown', '2022-04-01')), ['0032', '0033', '0037'], "saved 'unknown' still means either reason");
            assert.deepEqual(codes(await byAge('within_3', '2022-04-01')), ['0030', '0031', '0034', '0035'], 'purchase ages are unchanged');
            // The breakdowns and the bill drill share the filtered scope.
            const neverBreakdown = await withHistoryStart('2022-04-01', () => customerMisBreakdown({ ...scope, cohort: 'all', recency: 'never_purchased' }));
            assert.equal(neverBreakdown.eligible_bills, 0);
            assert.deepEqual(neverBreakdown.rows, []);
            // Unset start: "Never purchased" is refused with a clear 400, never answered with an empty list.
            for (const read of [customerMis, customerMisBreakdown, customerMisUnlinkedBills]) {
                await assert.rejects(withHistoryStart(undefined, () => read({ ...scope, cohort: 'all', recency: 'never_purchased' })),
                    (error) => error.status === 400 && /sales history start date, which is not configured yet/.test(error.message), read.name);
            }
            await assert.rejects(byAge('never_purchased', '2022-02-30'), { status: 400 }, 'an invalid start is refused too');
            const unknownUnset = await byAge('history_unknown', undefined);
            assert.deepEqual(codes(unknownUnset), ['0032', '0033', '0037'], 'without a start every customer with no purchase is history unknown');
            assert.deepEqual([unknownUnset.summary.never_purchased_customers, unknownUnset.summary.history_unknown_customers], [0, 3]);

            // An unhealed sales gap on or after the creation date withdraws the claim.
            await db.query(`INSERT INTO sales.branch_heal_queue VALUES('2024-01-01','HIST','pending')`);
            assert.equal(bucketOf(await withHistoryStart('2022-04-01', () => customerMis(scope)), '0032'), 'history_unknown');
            assert.equal((await byAge('never_purchased', '2022-04-01')).total, 0, 'the filter follows the gap');
            assert.deepEqual(codes(await byAge('history_unknown', '2022-04-01')), ['0032', '0033', '0037']);
            await db.query(`UPDATE sales.branch_heal_queue SET status='healed'`);
            assert.equal(bucketOf(await withHistoryStart('2022-04-01', () => customerMis(scope)), '0032'), 'never_purchased');
            // A gap before the customer existed does not matter.
            await db.query(`INSERT INTO sales.branch_heal_queue VALUES('2022-12-01','HIST','stuck')`);
            assert.equal(bucketOf(await withHistoryStart('2022-04-01', () => customerMis(scope)), '0032'), 'never_purchased');
            // An invalid setting is ignored, never guessed.
            assert.equal(bucketOf(await withHistoryStart('2022-02-30', () => customerMis(scope)), '0032'), 'history_unknown');
        });

        /* C360-25: a birthday stored with a placeholder year keeps its day and
           month in the register but has no turning age. crm.occurrence_on and
           crm.next_occurrence come from the real crm-schema.sql text. */
        await t.test('celebrations: a 1900 birthday is listed on its day with no age; a real year keeps its age', async () => {
            const schema = await readFile(new URL('../db/crm-schema.sql', import.meta.url), 'utf8');
            const functions = schema.match(/CREATE OR REPLACE FUNCTION crm\.occurrence_on[\s\S]*?\$occurrence_on\$;[\s\S]*?CREATE OR REPLACE FUNCTION crm\.next_occurrence[\s\S]*?\$next_occurrence\$;/);
            assert.ok(functions, 'the occurrence functions are defined in crm-schema.sql');
            await db.query(functions[0]);
            await db.query(`CREATE TABLE crm.celebrations(id BIGSERIAL PRIMARY KEY,branch_id INTEGER,cust_id TEXT,celebration_date DATE,
                    call_status TEXT,celebrated BOOLEAN,photo_data BYTEA,notes TEXT,wished_by_name TEXT,wished_at TIMESTAMPTZ);
                INSERT INTO crm.customers(id,branch_id,cust_id,unique_customer_id,name,birthday,anniversary) VALUES
                    (90,30,'0090','30/0090','Placeholder-year birthday','1900-08-15',NULL),
                    (91,30,'0091','30/0091','Real-year birthday','1985-08-15','1899-08-15');`);
            const listed = await celebrationsList({ user: { role: 'super_admin' }, from: '2026-08-10', to: '2026-08-20', branchId: 30 });
            const byCode = Object.fromEntries(listed.rows.map((row) => [row.customer_id, row]));
            assert.deepEqual(byCode['0090'].occasions.map(({ type, turning, year_known, date }) => ({ type, turning, year_known, date })),
                [{ type: 'birthday', turning: null, year_known: false, date: '15 Aug' }]);
            assert.equal(byCode['0090'].celebration_date, '2026-08-15', 'the next occurrence still works from day and month');
            assert.equal(byCode['0090'].birthday_year_known, false);
            assert.equal(byCode['0090'].anniversary_year_known, null, 'no anniversary recorded');
            assert.deepEqual(byCode['0091'].occasions.map(({ type, turning, year_known }) => ({ type, turning, year_known })), [
                { type: 'anniversary', turning: null, year_known: false },
                { type: 'birthday', turning: 41, year_known: true },
            ]);
            assert.equal(byCode['0091'].birthday_year_known, true);
            assert.equal(byCode['0091'].anniversary_year_known, false);
            assert.equal(byCode['0090'].birthday, '1900-08-15', 'the stored date is never rewritten');
        });

        /* U202 / U205: manual links in the Customer MIS. Runs last because the
           override history is append-only. June 2024 at showroom 7 before any
           override: A (7/0012, 125) and H (7/0012, 30) existing, B (7/0013, 90)
           new, C ambiguous (0012 and 0013, 75), D unlinked (no document, 40). */
        await t.test('U205: a manually linked ambiguous bill counts as linked, a source bill unlinked by an override leaves; the identity holds', async () => {
            const scope = { user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30', branchIds: [7] };
            let request = 0;
            const override = (action, entityKey, customerId, previousId, previousMethod) => db.query(`
                INSERT INTO crm.customer_link_overrides (entity_type, entity_key, action, customer_id, previous_customer_id, previous_link_method,
                    reason, actor_type, actor_id, actor_name, actor_role, request_key, request_fingerprint, result)
                VALUES ('bill', $1, $2, $3, $4, $5, 'Synthetic review', 'admin', 1, 'Synthetic admin', 'super_admin', $6, repeat('a', 64), '{}'::jsonb)`,
            [entityKey, action, customerId, previousId, previousMethod, `cleanup-r2-g2-mis-${String(request += 1).padStart(4, '0')}`]);
            const summaryOf = async () => {
                const report = await customerMis(scope);
                assert.equal(report.coverage.link_overrides, 'ok');
                assert.equal(report.coverage.link_basis, 'source_links_then_current_manual_overrides');
                assert.equal(reconciled(report.summary), Number(report.summary.net_amount), 'new + existing + unknown linked + unlinked = net');
                const { summary } = report;
                return {
                    report,
                    counts: [summary.eligible_bills, summary.unlinked_bills, summary.ambiguous_bills, summary.manually_linked_bills, summary.manually_unlinked_bills],
                    money: ['new_net', 'existing_net', 'unlinked_net', 'net_amount'].map((key) => (summary[key] === null ? null : Number(summary[key]))),
                };
            };
            const start = await summaryOf();
            assert.deepEqual(start.counts, [5, 1, 1, 0, 0]);
            assert.deepEqual(start.money, [90, 155, 115, 360]);

            // The ambiguous bill C, manually linked to 7/0013: linked, and new like 0013's first bill.
            await override('link', '2024/7/C', 51, null, 'none');
            const linked = await summaryOf();
            assert.deepEqual(linked.counts, [5, 1, 0, 1, 0], 'no longer ambiguous; one manually linked bill');
            assert.deepEqual(linked.money, [165, 155, 40, 360], 'C moves from unlinked to new');
            const thirteen = linked.report.rows.find((row) => row.customer_code === '0013');
            assert.deepEqual([thirteen.period_bill_count, Number(thirteen.period_net), thirteen.cohort], [2, 165, 'first_observed']);
            const bills = await customerMisBills({ ...scope, customerId: '7/0013' });
            assert.deepEqual(bills.rows.map((row) => [row.unique_bill_id, row.link_state]).sort(), [['2024/7/B', 'direct'], ['2024/7/C', 'manual']]);
            assert.equal(bills.link_overrides, 'ok');

            // The directly linked bill A, unlinked: counted for nobody and named as manually unlinked.
            await override('unlink', '2024/7/A', null, 50, 'direct');
            const unlinked = await summaryOf();
            assert.deepEqual(unlinked.counts, [5, 2, 0, 1, 1], 'A joins the unlinked bills and is counted as manually unlinked');
            assert.deepEqual(unlinked.money, [165, 30, 165, 360]);
            const drill = await customerMisUnlinkedBills(scope);
            assert.equal(drill.total, 2, 'the drill lists exactly the unlinked plus ambiguous bills');
            assert.deepEqual(drill.rows.map((row) => row.unique_bill_id).sort(), ['2024/7/A', '2024/7/D']);
            /* U205: the drill names the manual corrections beside its counts, equal to the report summary. */
            assert.deepEqual([drill.summary.manually_linked_bills, drill.summary.manually_unlinked_bills],
                [unlinked.report.summary.manually_linked_bills, unlinked.report.summary.manually_unlinked_bills]);
            assert.deepEqual([drill.summary.manually_linked_bills, drill.summary.manually_unlinked_bills], [1, 1],
                'C is manually linked (not listed); A is listed as manually unlinked');

            // Cohort: 7/0014 had no purchase; a manual link of D gives it its first, inside the period.
            assert.equal(unlinked.report.rows.find((row) => row.customer_code === '0014').cohort, 'unknown');
            await override('link', '2024/7/D', 52, null, 'none');
            const cohort = await summaryOf();
            assert.deepEqual(cohort.counts, [5, 1, 0, 2, 1]);
            assert.deepEqual(cohort.money, [205, 30, 125, 360], 'D is new for 0014');
            const fourteen = cohort.report.rows.find((row) => row.customer_code === '0014');
            assert.deepEqual([fourteen.cohort, fourteen.first_observed_purchase, fourteen.period_bill_count], ['first_observed', '2024-06-20', 1]);

            // Every breakdown reads the same linked set: first + repeat equals the linked net.
            const all = await customerMisBreakdown({ ...scope, dimension: 'all' });
            const types = Object.fromEntries(all.bill_types.map((row) => [row.bill_type, Number(row.net_amount)]));
            assert.equal((types.first_observed_bill || 0) + (types.repeat_bill || 0), cohort.money[0] + cohort.money[1]);
            assert.equal(all.basis.link_overrides, 'ok');
        });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
        await db.query('DROP SCHEMA IF EXISTS kitty,payments,sales,crm,core CASCADE').catch(() => {});
        await disposable.close();
    }
});
