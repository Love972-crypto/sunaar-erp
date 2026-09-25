import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    buildCustomerMisQuery, customerMis, customerMisBills, customerMisBreakdown, monthsBefore, observedRecency, validMisDate,
} from '../src/services/crmCustomerMis.service.js';
import { resetLinkOverrideCache } from '../src/services/crmLinkOverrides.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { BILL_IDENTITY_AGGREGATES, QUALIFYING_BILL_PREDICATE, SOURCE_BILL_AGGREGATES, qualifiedBillsSql } from '../src/services/customerPurchaseHistory.service.js';

const user = { role: 'super_admin' };
const filters = { user, from: '2024-06-01', to: '2024-06-30' };
const firstWord = (sql) => String(sql).trim().split(/\s+/)[0];
/* Runs `work` with SALES_HISTORY_START set (or unset), restoring it after. */
const withHistoryStart = async (value, work) => {
    const original = process.env.SALES_HISTORY_START;
    if (value === undefined) delete process.env.SALES_HISTORY_START;
    else process.env.SALES_HISTORY_START = value;
    try { return await work(); } finally {
        if (original === undefined) delete process.env.SALES_HISTORY_START;
        else process.env.SALES_HISTORY_START = original;
    }
};

test('purchase age uses calendar months, exact older-bucket boundaries and leap-year clamping', () => {
    assert.equal(monthsBefore('2024-05-31', 3), '2024-02-29');
    assert.equal(monthsBefore('2025-05-31', 3), '2025-02-28');
    assert.equal(monthsBefore('2024-02-29', 12), '2023-02-28');
    const end = '2026-09-13';
    for (const [date, bucket] of [
        ['2026-06-14', 'within_3'], ['2026-06-13', 'months_3_6'], ['2026-03-14', 'months_3_6'],
        ['2026-03-13', 'months_6_12'], ['2025-09-14', 'months_6_12'], ['2025-09-13', 'months_12_plus'],
        [null, 'unknown'], ['2026-09-14', 'unknown'],
    ]) assert.equal(observedRecency(date, end), bucket, String(date));
    assert.throws(() => validMisDate('2025-02-29'), { status: 400 });
    assert.throws(() => validMisDate('2024-02-30'), { status: 400 });
});

test('qualification preserves full lookback, invoice grain, as-of returns and ambiguous/unlinked sales', () => {
    const { sql, params, includeUnlinked } = buildCustomerMisQuery(filters);
    const source = sql.slice(sql.indexOf('source_bills AS'), sql.indexOf('customer_links AS'));
    assert.match(source, /GROUP BY s\.unique_bill_id,s\._branch_id/);
    assert.match(source, /s\.sale_date<=\$2::date/);
    assert.doesNotMatch(source, /sale_date>=\$1|sale_date BETWEEN/);
    assert.match(sql, /l\.identity_count=1 AND c\.unique_customer_id=l\.candidate_key/);
    assert.match(sql, /WHEN l\.identity_count>1 THEN 'ambiguous'/);
    assert.match(sql, /WHERE purchase_date IS NOT NULL AND invalid_lines=0 AND net_amount>0/);
    assert.match(sql, /MIN\(purchase_date\) AS first_observed_purchase/);
    assert.match(sql, /WHEN h\.first_observed_purchase<\$1::date THEN 'existing' ELSE 'unknown'/);
    assert.match(sql, /b\.unique_customer_id IS NULL AND \$10::boolean/);
    // created_date feeds only the never-purchased rule (U214); it is never used as a purchase date.
    assert.doesNotMatch(sql, /qty\s*\*\s*s\.finalsalepricewithtax|net_corrected|created_date AS purchase_date|purchase_date.*created_date/);
    assert.equal(includeUnlinked, true);
    assert.deepEqual(params.slice(0, 6), ['2024-06-01', '2024-06-30', [], '2024-03-30', '2023-12-30', '2023-06-30']);
});

test('MIS and the customer-keyed directory/profile SQL are composed from one qualifying definition', () => {
    const { sql } = buildCustomerMisQuery(filters);
    const keyed = qualifiedBillsSql({ keysParam: '$1', asOfParam: '$2' });
    for (const fragment of [
        SOURCE_BILL_AGGREGATES,
        BILL_IDENTITY_AGGREGATES,
        `WHERE ${QUALIFYING_BILL_PREDICATE}`,
        "WHEN l.identity_count>1 THEN 'ambiguous' WHEN c.id IS NULL THEN 'unlinked' ELSE 'direct'",
        'l.identity_count=1 AND c.unique_customer_id=l.candidate_key AND c.branch_id=s.branch_id',
    ]) {
        assert.ok(sql.includes(fragment), `MIS SQL carries: ${fragment.slice(0, 60)}`);
        assert.ok(keyed.includes(fragment), `customer-keyed SQL carries: ${fragment.slice(0, 60)}`);
    }
    // The keyed variant reaches payments and sales by branch + customer / branch + invoice,
    // never by the unindexed computed bill key alone.
    assert.match(keyed, /p\._branch_id=k\.branch_id AND p\.customer_id=k\.customer_code/);
    assert.match(keyed, /s\._branch_id=cb\.branch_id AND s\.invno=cb\.invoice_no/);
    assert.match(keyed, /p\._branch_id=cb\.branch_id AND p\.invoice_no=cb\.invoice_no/);
    assert.match(keyed, /s\.sale_date>=make_date\(cb\.bill_fy_year,4,1\) AND s\.sale_date<make_date\(cb\.bill_fy_year\+1,4,1\)/);
    assert.throws(() => qualifiedBillsSql({ keysParam: "'7/0012'", asOfParam: '$2' }), /placeholder/);
});

test('filters are bound safely; customer-only filters exclude identity-less bills explicitly', () => {
    const query = buildCustomerMisQuery({ ...filters, branchIds: '7,9,7', q: "_%'", cohort: 'existing' });
    assert.deepEqual(query.filters.branchIds, [7, 9]);
    assert.equal(query.includeUnlinked, false);
    assert.equal(query.params[8], "%\\_\\%'%");
    assert.doesNotMatch(query.sql, /_%'/);
    for (const extra of [{ user: { role: 'admin' } }, { branchIds: '7,0' }, { cohort: 'new' }, { recency: '365_days' }, { from: '2024-07-01' }, { to: '2099-01-01' }]) {
        assert.throws(() => buildCustomerMisQuery({ ...filters, ...extra }));
    }
});

test('U214: never purchased and history unknown filter one classification on customer_rows; never purchased needs a configured start', async () => {
    const customerRows = (sql) => sql.slice(sql.indexOf('customer_rows AS ('), sql.indexOf('filtered_customers AS ('));
    await withHistoryStart(undefined, () => {
        assert.throws(() => buildCustomerMisQuery({ ...filters, recency: 'never_purchased' }),
            (error) => error.status === 400 && /sales history start date, which is not configured yet/.test(error.message));
        const unknown = buildCustomerMisQuery({ ...filters, recency: 'history_unknown' });
        assert.equal(unknown.params[7], 'history_unknown');
        assert.equal(unknown.includeUnlinked, false, 'a customer-level filter cannot match identity-less bills');
        assert.equal(unknown.historyConfig.state, 'not_configured');
        // Unset start: the effective history start is NULL, so nobody can be called never purchased.
        assert.match(customerRows(unknown.sql), /IS NULL OR \(NULL::date\) IS NULL/);
        assert.equal(buildCustomerMisQuery({ ...filters, recency: 'unknown' }).filters.recency, 'unknown', 'saved states keep the combined value');
    });
    await withHistoryStart('2022-02-30', () => {
        assert.throws(() => buildCustomerMisQuery({ ...filters, recency: 'never_purchased' }), { status: 400 }, 'an invalid start is never guessed');
    });
    await withHistoryStart('2022-04-01', () => {
        const query = buildCustomerMisQuery({ ...filters, recency: 'never_purchased' });
        assert.equal(query.params[7], 'never_purchased');
        assert.equal(query.historyConfig.configured, '2022-04-01');
        const rows = customerRows(query.sql);
        assert.match(rows, /DATE '2022-04-01'/, 'the validated start is inlined, so the placeholder numbering is unchanged');
        assert.match(rows, /\(c\.created_date\) >= \(CASE WHEN \(r\.active_since\) IS NULL/);
        assert.match(rows, /\(g\.last_gap IS NULL OR g\.last_gap<c\.created_date\)/);
        assert.match(rows, /END AS inactivity_bucket\s+FROM crm\.customers c JOIN roster r/);
        assert.match(rows, /LEFT JOIN heal_gaps g ON g\.branch_code=r\.code/);
        assert.equal(query.sql.match(/heal_gaps AS \(/g).length, 1, 'the heal-gap pass is defined once, before customer_rows');
        assert.match(query.sql, /AND \(\$8='all' OR recency=\$8 OR \(recency='unknown' AND inactivity_bucket=\$8\)\)/);
        assert.equal(query.params.length, 10, 'no extra placeholder: callers still start at $11');
    });
});

test('MIS page, totals and whole-roster coverage come from ONE data statement in a read-only snapshot with fixed PAGINATION_PAGE_SIZE paging', async () => {
    const original = pool.connect;
    const queries = [];
    let released = false;
    pool.connect = async () => ({ query: async (sql, params) => {
        queries.push({ sql, params });
        if (firstWord(sql) === 'WITH') {
            return { rows: [{
                /* The statement clamps page 999 onto the last page. */
                total: 31, page: Math.ceil(31 / PAGINATION_PAGE_SIZE),
                page_rows: [{ unique_customer_id: '7/0012', cohort: 'first_observed', branch_closed: false }],
                summary: { eligible_bills: 4, net_amount: '500.00', existing_net: '300.00', unknown_linked_net: '100.00', unlinked_net: '100.00' },
                showrooms: [{ branch_id: 9, closed: false, coverage: false, coverage_state: 'registered_not_trading', net_amount: null }],
            }] };
        }
        return { rows: [] };
    }, release: () => { released = true; } });
    try {
        const report = await customerMis({ ...filters, page: 999, perPage: 200 });
        assert.equal(report.page, Math.ceil(31 / PAGINATION_PAGE_SIZE));
        assert.equal(report.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(report.total, 31);
        assert.equal(report.pages, Math.ceil(31 / PAGINATION_PAGE_SIZE));
        assert.equal(report.rows[0].unique_customer_id, '7/0012');
        assert.equal(report.summary.net_amount, '500.00');
        assert.equal(report.summary.verified_new_customers, null);
        assert.equal(report.showrooms[0].net_amount, null);
        assert.equal(report.coverage.lifetime, 'unverified');
        assert.equal(report.coverage.closed_showrooms, 'retained_in_results');
        // Exactly one data statement between BEGIN and COMMIT (BUGB-15 / CRM-26).
        assert.deepEqual(queries.map(({ sql }) => firstWord(sql)), ['BEGIN', 'WITH', 'COMMIT']);
        assert.match(queries[0].sql, /REPEATABLE READ READ ONLY/);
        const data = queries[1];
        assert.deepEqual(data.params.slice(-2), [999, PAGINATION_PAGE_SIZE]);
        assert.equal(data.params.length, 12);
        assert.match(data.sql, /LEAST\(\$11::int,GREATEST\(1,CEIL\(total::numeric\/\$12::int\)::int\)\) AS page/);
        assert.match(data.sql, /LIMIT \$12::int OFFSET \(\(SELECT page FROM page_window\)-1\)\*\$12::int/);
        assert.match(data.sql, /FROM roster r LEFT JOIN/);
        for (const output of ['AS page_rows', 'AS summary', 'AS showrooms']) assert.ok(data.sql.includes(output), output);
        // Money leaves SQL as NUMERIC text; dates as calendar text.
        assert.match(data.sql, /period_net::text AS period_net/);
        assert.match(data.sql, /SUM\(net_amount\)::text AS net_amount/);
        assert.match(data.sql, /last_observed_purchase::text AS last_observed_purchase/);
        assert.doesNotMatch(data.sql, /::float/);
        // The no-purchase counts read the builder's classification, not a second pass (U214).
        assert.match(data.sql, /FROM filtered_customers WHERE last_observed_purchase IS NULL\) no_purchase/);
        assert.doesNotMatch(data.sql, /classified_customers|LEFT JOIN crm\.customers cc/);
        assert.equal(released, true);
    } finally { pool.connect = original; }
});

test('U214: a never-purchased report without a configured history start is refused before any transaction opens', async () => {
    const original = pool.connect;
    let connects = 0;
    pool.connect = async () => {
        connects += 1;
        return { query: async (sql) => ({ rows: firstWord(sql) === 'WITH' ? [{ total: 0, page: 1, page_rows: [] }] : [] }), release: () => {} };
    };
    try {
        await withHistoryStart(undefined, async () => {
            await assert.rejects(customerMis({ ...filters, recency: 'never_purchased' }), { status: 400 });
            await assert.rejects(customerMisBills({ ...filters, recency: 'never_purchased', customerId: '7/0012' }), { status: 400 });
            assert.equal(connects, 0, 'the refusal happens before the read snapshot');
            const unset = await customerMis({ ...filters, recency: 'history_unknown' });
            assert.equal(unset.coverage.never_purchased_filter, 'history_start_not_set');
            assert.equal(unset.coverage.sales_history_start, null);
            assert.equal(unset.filters.recency, 'history_unknown');
        });
        await withHistoryStart('2022-04-01', async () => {
            const configured = await customerMis({ ...filters, recency: 'never_purchased' });
            assert.equal(configured.coverage.never_purchased_filter, 'available');
            assert.equal(configured.coverage.sales_history_start, '2022-04-01');
            assert.equal(configured.filters.recency, 'never_purchased');
        });
    } finally { pool.connect = original; }
});

/* U202 / U205: with link storage the shared purchase CTEs apply current
   manual links; the MIS counts link_state 'manual' as linked and reports the
   manual counts. Without it the read is retried on source links only and the
   two counts are null, never 0. */
test('U205: the MIS applies current manual links; without link storage it retries on source links and the manual counts are null', async () => {
    const original = pool.connect;
    const statements = [];
    let missing = false;
    pool.connect = async () => ({ query: async (sql) => {
        statements.push(sql);
        if (firstWord(sql) !== 'WITH') return { rows: [] };
        if (missing && /crm\.v_customer_link_current/.test(sql)) {
            throw Object.assign(new Error('relation "crm.v_customer_link_current" does not exist'), { code: '42P01' });
        }
        return { rows: [{ total: 0, page: 1, page_rows: [], summary: { eligible_bills: 0 }, showrooms: [] }] };
    }, release: () => {} });
    try {
        resetLinkOverrideCache();
        const linked = await customerMis(filters);
        const sql = statements.find((text) => firstWord(text) === 'WITH');
        assert.match(sql, /LEFT JOIN crm\.v_customer_link_current o ON o\.entity_type='bill' AND o\.entity_key=s\.unique_bill_id/);
        assert.match(sql, /THEN 'manual' ELSE 'unlinked' END/);
        assert.match(sql, /CASE WHEN b\.link_state IN \('direct','manual'\) AND h\.first_observed_purchase BETWEEN/);
        assert.match(sql, /COUNT\(\*\) FILTER \(WHERE link_state='manual'\)::int AS manually_linked_bills/);
        assert.match(sql, /COUNT\(\*\) FILTER \(WHERE link_override='unlink' AND source_link_state='direct'\)::int AS manually_unlinked_bills/);
        assert.match(sql, /FILTER \(WHERE link_state NOT IN \('direct','manual'\)\)\)::text AS unlinked_net/);
        assert.equal(linked.coverage.link_overrides, 'ok');
        assert.equal(linked.coverage.link_basis, 'source_links_then_current_manual_overrides');

        statements.length = 0;
        missing = true;
        resetLinkOverrideCache();
        const originalWarn = console.warn;
        console.warn = () => {};
        let plain;
        try { plain = await customerMis(filters); } finally { console.warn = originalWarn; }
        const retried = statements.filter((text) => firstWord(text) === 'WITH');
        assert.equal(retried.length, 2, 'one failed read with links, one on source links only');
        assert.doesNotMatch(retried[1], /v_customer_link_current/);
        assert.match(retried[1], /NULL::int AS manually_linked_bills/);
        assert.match(retried[1], /CASE WHEN b\.link_state='direct' AND h\.first_observed_purchase BETWEEN/);
        assert.equal(plain.coverage.link_overrides, 'storage_not_configured');
        assert.equal(plain.coverage.link_basis, 'source_links_only');
    } finally { pool.connect = original; resetLinkOverrideCache(); }
});

/* U215: dimension=all answers every breakdown from ONE statement in one
   read-only snapshot; each dimension keeps its single-dimension shape. */
test('U215: breakdown dimension=all reads category, payment mode, salesperson and showroom in one read-only statement', async () => {
    const original = pool.connect;
    const statements = [];
    pool.connect = async () => ({ query: async (sql, params) => {
        statements.push({ sql, params });
        if (firstWord(sql) !== 'WITH') return { rows: [] };
        return { rows: [{
            category: [{ key: 'gold-plain', bill_count: 2, net_amount: '200.00' }],
            payment_mode: { bill_count: 2, amount_cash: '150.00', bills_cash: 2, amount_upi: null, bills_upi: 0 },
            salesperson: [{ key: 'ASHA', bill_count: 2 }],
            showroom: [{ key: 'CHK', coverage: true, bill_count: 2 }, { key: 'NEW', coverage: false, bill_count: 0 }],
            modes: { bill_count: 2, amount_cash: '150.00', bills_cash: 2 },
            bill_types: [{ bill_type: 'repeat_bill', bill_count: 2 }], returns_trend: [], eligible_bills: 2,
        }] };
    }, release: () => {} });
    try {
        resetLinkOverrideCache();
        const all = await customerMisBreakdown({ ...filters, dimension: 'all' });
        assert.deepEqual(statements.map(({ sql }) => firstWord(sql)), ['BEGIN', 'WITH', 'COMMIT'], 'one statement, one snapshot');
        assert.match(statements[0].sql, /REPEATABLE READ READ ONLY/);
        const sql = statements[1].sql;
        for (const name of ['category_lines AS', 'category_rows AS', 'salesperson_lines AS', 'salesperson_rows AS', 'showroom_rows AS', 'payment_mode_rows AS']) {
            assert.ok(sql.includes(name), name);
        }
        for (const output of ['AS category', 'AS payment_mode', 'AS salesperson', 'AS showroom', 'AS bill_types', 'AS returns_trend', 'AS eligible_bills']) {
            assert.ok(sql.includes(output), output);
        }
        assert.equal(all.dimension, 'all');
        assert.deepEqual(Object.keys(all.breakdowns), ['category', 'payment_mode', 'salesperson', 'showroom']);
        assert.deepEqual(all.breakdowns.category, { dimension: 'category', rows: [{ key: 'gold-plain', bill_count: 2, net_amount: '200.00' }], bills_matched: null });
        assert.equal(all.breakdowns.payment_mode.bills_matched, 2);
        const cash = all.breakdowns.payment_mode.rows.find((row) => row.key === 'cash');
        const upi = all.breakdowns.payment_mode.rows.find((row) => row.key === 'upi');
        assert.deepEqual([cash.net_amount, cash.bill_count, cash.coverage], ['150.00', 2, true]);
        assert.deepEqual([upi.net_amount, upi.bill_count, upi.coverage], [null, null, false], 'no recorded movement is No data, never 0');
        assert.equal(all.breakdowns.showroom.rows.length, 2);
        assert.equal(all.eligible_bills, 2);
        assert.equal(all.basis.link_overrides, 'ok');

        statements.length = 0;
        const single = await customerMisBreakdown({ ...filters, dimension: 'payment_mode' });
        assert.equal(single.dimension, 'payment_mode');
        assert.equal(single.bills_matched, 2);
        assert.ok(statements[1].sql.includes('dimension_rows AS'), 'a single dimension keeps its own CTE name');
        await assert.rejects(customerMisBreakdown({ ...filters, dimension: 'everything' }), { status: 400 });
    } finally { pool.connect = original; resetLinkOverrideCache(); }
});

test('report errors release the read transaction; bill drilldown is one read-only statement in canonical customer scope', async () => {
    const originalConnect = pool.connect;
    const statements = [];
    pool.connect = async () => ({
        query: async (sql) => { statements.push(sql); if (firstWord(sql) === 'WITH') throw new Error('Synthetic read failure'); return { rows: [] }; },
        release: () => statements.push('RELEASE'),
    });
    try {
        await assert.rejects(customerMis(filters), /Synthetic read failure/);
        assert.deepEqual(statements.slice(-2), ['ROLLBACK', 'RELEASE']);
        await assert.rejects(customerMisBills({ ...filters, customerId: '7/0012' }), /Synthetic read failure/);
        assert.deepEqual(statements.slice(-2), ['ROLLBACK', 'RELEASE']);

        const calls = [];
        pool.connect = async () => ({
            query: async (sql, params) => {
                calls.push({ sql, params });
                return { rows: firstWord(sql) === 'WITH' ? [{ total: 0, page: 1, page_rows: [] }] : [] };
            },
            release: () => {},
        });
        const result = await customerMisBills({ ...filters, customerId: '7/0012', page: 99 });
        assert.equal(result.page, 1);
        assert.equal(result.total, 0);
        assert.deepEqual(result.rows, []);
        assert.deepEqual(calls.map(({ sql }) => firstWord(sql)), ['BEGIN', 'WITH', 'COMMIT']);
        assert.match(calls[0].sql, /READ ONLY/);
        assert.match(calls[1].sql, /FROM scoped_period_bills WHERE unique_customer_id=\$11/);
        assert.match(calls[1].sql, /LIMIT \$13::int OFFSET/);
        assert.equal(calls[1].params[10], '7/0012');
        assert.deepEqual(calls[1].params.slice(-2), [99, PAGINATION_PAGE_SIZE]);
        const before = calls.length;
        for (const customerId of ['', '0/12', '07/12', '../x']) {
            await assert.rejects(customerMisBills({ ...filters, customerId }), { status: 400 });
        }
        assert.equal(calls.length, before, 'invalid customer keys never open a transaction');
    } finally { pool.connect = originalConnect; }
});
