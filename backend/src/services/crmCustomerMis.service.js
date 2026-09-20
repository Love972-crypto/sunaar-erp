import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE, exportPagination, exportRequested, operationalPagination } from '../utils/pagination.js';
import { assertCustomerAnalyticsAccess } from './crmCustomer.service.js';
import { linkOverrideStatus, withLinkOverrides } from './crmLinkOverrides.service.js';
import {
    calendarMonthsBefore, classifyInactivity, configuredHistoryStartSql, effectiveHistoryStartSql, inactivityBucketSql,
    isCustomerKey, LINKED_BILL_STATES_SQL, NEW_CUSTOMER_BASIS, purchaseHistoryCtesForRoster, SALES_HEAL_GAPS_CTE,
    salesHistoryStartConfig, todayIST,
} from './customerPurchaseHistory.service.js';

/* Manual links (U202, U205). Every MIS read runs inside withLinkOverrides:
   with the link storage the shared purchase CTEs apply current manual bill
   links, so link_state 'manual' (a bill a current link gives a customer)
   counts as linked, and a source-linked bill a current 'unlink' removed
   reads 'unlinked'. Without it every figure uses source links only and the
   two manual counts are null, never 0. */
/* `column` is linked (or not). Without link storage the text is the
   source-only predicate exactly as before. */
const isLinkedSql = (column, linkOverrides) => (linkOverrides ? `${column} IN ${LINKED_BILL_STATES_SQL}` : `${column}='direct'`);
const notLinkedSql = (column, linkOverrides) => (linkOverrides ? `${column} NOT IN ${LINKED_BILL_STATES_SQL}` : `${column}<>'direct'`);
const withMisLinks = async (work) => {
    const { value, linkOverrides } = await withLinkOverrides(work);
    return { value, links: linkOverrideStatus(linkOverrides) };
};

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
export const validMisDate = (value) => {
    const raw = String(value || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(Date.parse(`${raw}T00:00:00Z`))
        || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw) fail('Choose valid report dates.');
    return raw;
};
/* Calendar months are the shared rule (customerPurchaseHistory
   calendarMonthsBefore); this keeps the MIS date validation message. */
export const monthsBefore = (asOf, months) => calendarMonthsBefore(validMisDate(asOf), months);
/* Age of the last observed qualifying purchase, by the shared
   classifyInactivity. 'unknown' when there is none (or it is later than
   asOf): purchase age alone cannot tell "never purchased" from "history
   unknown" — the report's inactivity_bucket does that (customer_rows in
   buildCustomerMisQuery). */
export const observedRecency = (lastPurchase, asOf) => {
    if (!lastPurchase) return 'unknown';
    const bucket = classifyInactivity({ lastQualifyingPurchase: validMisDate(lastPurchase), asOf: validMisDate(asOf) }).inactivity_bucket;
    return bucket === 'history_unknown' ? 'unknown' : bucket;
};
/* 'first_observed' is the customer cohort the owner calls "new within
   available history" (OQ-14); the value keeps its name so saved report
   states and links still apply. */
const cohorts = new Set(['all', 'existing', 'first_observed', 'unknown']);
/* History-age filters. The four ages bucket the last qualifying purchase.
   'never_purchased' and 'history_unknown' split the customers with NO
   qualifying purchase by the shared inactivity rule (owner decision U214,
   19-Sep-2026). 'unknown' ("no qualifying purchase", either reason) stays
   valid so saved report states and links still apply. */
const recencies = new Set([
    'all', 'within_3', 'months_3_6', 'months_6_12', 'months_12_plus', 'unknown', 'never_purchased', 'history_unknown',
]);
/* U214: "Never purchased" is a claim about complete history, so it is
   refused outright until SALES_HISTORY_START is configured — never answered
   with an empty list that would read as "nobody". */
export const NEVER_PURCHASED_NEEDS_HISTORY_START = 'Never purchased needs the sales history start date, which is not configured yet. '
    + 'Choose "No purchase seen · history unknown" or another history age.';

const present = (value) => value !== undefined && value !== null && String(value).trim() !== '';
/* Segment thresholds (CRM-24). Both are validated before any SQL is built and
   are always bound, never interpolated; the chip on screen states the figure. */
const positiveCount = (value) => {
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count <= 0) fail('Choose a whole number of period bills, 1 or more.');
    return count;
};
const rupeeAmount = (value) => {
    const raw = String(value).trim();
    if (!/^\d{1,15}(\.\d{1,2})?$/.test(raw)) fail('Enter a period net amount in rupees, up to two decimals.');
    return raw;
};

export function buildCustomerMisQuery({
    user, from, to, branchIds, cohort = 'all', recency = 'all', q = '', minPeriodBills, minPeriodNet, linkOverrides = false,
} = {}) {
    assertCustomerAnalyticsAccess(user);
    const end = validMisDate(to || todayIST());
    const start = validMisDate(from || `${end.slice(0, 7)}-01`);
    if (start > end || end > todayIST()) fail('Report dates must be in order and cannot extend into the future.');
    if (!cohorts.has(cohort) || !recencies.has(recency)) fail('Choose supported customer report filters.');
    // Read once per request, so the filter, the bucket and the coverage label agree.
    const historyConfig = salesHistoryStartConfig();
    if (recency === 'never_purchased' && historyConfig.state !== 'configured') fail(NEVER_PURCHASED_NEEDS_HISTORY_START);
    const ids = (Array.isArray(branchIds) ? branchIds : String(branchIds || '').split(',')).filter((v) => v !== '').map(Number);
    if (ids.some((v) => !Number.isSafeInteger(v) || v <= 0)) fail('Choose valid showrooms.');
    const search = String(q || '').trim();
    if (search.length > 100) fail('Keep customer search within 100 characters.');
    const thresholds = [3, 6, 12].map((months) => monthsBefore(end, months));
    const minBills = present(minPeriodBills) ? positiveCount(minPeriodBills) : null;
    const minNet = present(minPeriodNet) ? rupeeAmount(minPeriodNet) : null;
    /* A segment threshold is a customer-level filter, so identity-less bills
       cannot match it either: they leave the scope exactly as a cohort,
       recency or search filter removes them. */
    const segmented = minBills !== null || minNet !== null;
    const params = [start, end, [...new Set(ids)], ...thresholds, cohort, recency,
        `%${search.replace(/[\\%_]/g, '\\$&')}%`, cohort === 'all' && recency === 'all' && !search && !segmented];
    /* Appended AFTER the ten fixed parameters, so every caller's own
       placeholders start at params.length + 1 whether or not a segment is set. */
    const segments = [];
    if (minBills !== null) { params.push(minBills); segments.push(`period_bill_count>=$${params.length}`); }
    if (minNet !== null) { params.push(minNet); segments.push(`period_net>=$${params.length}::numeric`); }
    /* Never purchased versus history unknown (C360-11): the same
       inactivityBucketSql as the directory and profile, over the same inputs —
       SALES_HISTORY_START (a validated server setting, inlined as a DATE
       literal because the placeholder numbering above is fixed), the
       showroom's active_since, the customer's created date and the sales heal
       queue. It lives on customer_rows so the history-age filter, the page,
       the summary, the segments and every breakdown read one classification. */
    const inactivity = inactivityBucketSql({
        lastPurchase: 'h.last_observed_purchase',
        createdDate: 'c.created_date',
        historyStart: effectiveHistoryStartSql({ activeSinceExpr: 'r.active_since', configuredExpr: configuredHistoryStartSql(historyConfig) }),
        coverageComplete: '(g.last_gap IS NULL OR g.last_gap<c.created_date)',
        asOfParam: '$2', months3Param: '$4', months6Param: '$5', months12Param: '$6',
    });
    // Each source is reduced to one FY/showroom/invoice before combining it.
    // Positive sale lines establish purchase date. Receipt dates and returns
    // cannot reset it. Later returns are excluded by the as-of cutoff.
    // source_bills → qualified_bills is the shared definition used by the
    // directory and the Customer 360 profile (customerPurchaseHistory.service.js).
    //
    // New within available history (owner decision OQ-14): no history-length
    // rule. A directly linked period bill is 'new' when its customer's first
    // qualifying purchase in ALL available data (each showroom's active_since
    // through the end date) falls in the period, 'existing' when it falls
    // before. Unlinked and ambiguous bills stay out of both. So
    // new_net + existing_net + unknown_linked_net + unlinked_net = net_amount,
    // and unknown_linked_net is only ever non-null if a linked customer had no
    // history row, which the definition cannot produce. With link storage a
    // manually linked bill ('manual') is linked exactly like a direct one.
    const sql = `WITH roster AS (
        -- HISTORICAL join: no is_active filter. A deactivated showroom keeps its customers, bills and
        -- net amounts in every period, labelled by closed, so totals never change after closure
        -- (owner decision 14-Sep-2026, batch 7). Selectors still read is_active=TRUE (directoryOptions).
        SELECT id,code,name,active_since,(is_active IS NOT TRUE) AS closed FROM core.v_active_branches
        WHERE cardinality($3::int[])=0 OR id=ANY($3::int[])
    ), ${purchaseHistoryCtesForRoster({ rosterCte: 'roster', asOfParam: '$2', linkOverrides })}, customer_history AS (
        SELECT unique_customer_id,MIN(purchase_date) AS first_observed_purchase,MAX(purchase_date) AS last_observed_purchase,
            COUNT(*)::int AS observed_bill_count
        FROM qualified_bills WHERE unique_customer_id IS NOT NULL GROUP BY unique_customer_id
    ), period_bills AS (
        SELECT b.*,CASE WHEN ${isLinkedSql('b.link_state', linkOverrides)} AND h.first_observed_purchase BETWEEN $1::date AND $2::date THEN 'new'
            WHEN h.first_observed_purchase<$1::date THEN 'existing' ELSE 'unknown' END AS reconciliation_cohort
        FROM qualified_bills b LEFT JOIN customer_history h ON h.unique_customer_id=b.unique_customer_id
        WHERE b.purchase_date BETWEEN $1::date AND $2::date
    ), period_customers AS (
        SELECT unique_customer_id,COUNT(*)::int AS period_bill_count,SUM(gross_amount) AS period_gross,
            SUM(return_amount) AS period_returns,SUM(net_amount) AS period_net
        FROM period_bills WHERE unique_customer_id IS NOT NULL GROUP BY unique_customer_id
    ), ${SALES_HEAL_GAPS_CTE}, customer_rows AS (
        -- history_since: where this showroom's available history starts (the bills above are read from it).
        -- created_date is only an input to the never-purchased rule below; it is never a purchase date.
        SELECT c.id AS customer_row_id,c.unique_customer_id,c.cust_id AS customer_code,c.name AS customer_name,c.branch_id,
            r.code AS branch_code,r.closed AS branch_closed,r.active_since AS history_since,
            h.first_observed_purchase,h.last_observed_purchase,h.observed_bill_count,
            p.period_bill_count,p.period_gross,p.period_returns,p.period_net,
            CASE WHEN h.first_observed_purchase<$1::date THEN 'existing'
                WHEN h.first_observed_purchase BETWEEN $1::date AND $2::date THEN 'first_observed' ELSE 'unknown' END AS cohort,
            CASE WHEN h.last_observed_purchase IS NULL THEN 'unknown'
                WHEN h.last_observed_purchase>$4::date THEN 'within_3'
                WHEN h.last_observed_purchase>$5::date THEN 'months_3_6'
                WHEN h.last_observed_purchase>$6::date THEN 'months_6_12' ELSE 'months_12_plus' END AS recency,
            ${inactivity} AS inactivity_bucket
        FROM crm.customers c JOIN roster r ON r.id=c.branch_id
        LEFT JOIN customer_history h ON h.unique_customer_id=c.unique_customer_id
        LEFT JOIN period_customers p ON p.unique_customer_id=c.unique_customer_id
        LEFT JOIN heal_gaps g ON g.branch_code=r.code
    ), filtered_customers AS (
        -- A purchase age matches recency; 'never_purchased' / 'history_unknown' match a customer
        -- with no qualifying purchase by its inactivity bucket (U214).
        SELECT * FROM customer_rows WHERE ($7='all' OR cohort=$7)
            AND ($8='all' OR recency=$8 OR (recency='unknown' AND inactivity_bucket=$8))
            AND (customer_name ILIKE $9 OR customer_code ILIKE $9)${segments.map((clause) => `
            AND ${clause}`).join('')}
    ), scoped_period_bills AS (
        SELECT b.* FROM period_bills b WHERE EXISTS (SELECT 1 FROM filtered_customers c WHERE c.unique_customer_id=b.unique_customer_id)
            OR (b.unique_customer_id IS NULL AND $10::boolean)
    )`;
    return { sql, params, range: { from: start, to: end }, thresholds, historyConfig, linkOverrides,
        filters: { branchIds: [...new Set(ids)], cohort, recency, q: search, minPeriodBills: minBills, minPeriodNet: minNet },
        includeUnlinked: params[9] };
}

// A clamped page: out-of-range requests land on the last page (page 1 when empty).
const pageWindowCte = (totalSource, pageParam, sizeParam) => `page_window AS (
        SELECT total,LEAST(${pageParam}::int,GREATEST(1,CEIL(total::numeric/${sizeParam}::int)::int)) AS page
        FROM (SELECT COUNT(*)::int AS total FROM ${totalSource}) counted
    )`;

const readOnlySnapshot = async (work) => {
    const connection = await pool.connect();
    try {
        await connection.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(connection);
        await connection.query('COMMIT');
        return result;
    } catch (error) { await connection.query('ROLLBACK'); throw error; }
    finally { connection.release(); }
};

export async function customerMis(options = {}) {
    buildCustomerMisQuery(options); // validate before any link-storage probe
    const { value, links } = await withMisLinks((linkOverrides) => customerMisWith(options, linkOverrides));
    return { ...value, coverage: { ...value.coverage, link_overrides: links } };
}

async function customerMisWith(options, linkOverrides) {
    const query = buildCustomerMisQuery({ ...options, linkOverrides });
    /* Export mode (GAP-07, 20-Sep-2026). The screen keeps the operational
       fixed-15 page, untouched. A browser-built export asks for ?export=1 and
       gets the bounded export page instead, because this read is not a cheap
       page scan: it rebuilds each customer's history over ALL available
       history (8.7 s for every showroom on 50,000 customers,
       docs/implementation/customer-mis-contract.md). Looping it fifteen rows
       at a time repeated that aggregate thousands of times, so the customer
       purchase report could never actually leave the app as a file. */
    const exporting = exportRequested(options.export);
    const requested = exporting
        ? exportPagination({ page: options.page, perPage: options.perPage })
        : operationalPagination({ page: options.page });
    const pageSize = requested.perPage;
    /* The summary, the no-purchase split, the available-history dates and the
       whole showroom roster describe the WHOLE report, not the page: they are
       identical on every page. An export therefore reads them once, with its
       first page, instead of rebuilding the all-history aggregate six ways for
       every page of rows. The unreferenced CTEs are then never executed. */
    const wholeReport = !exporting || requested.page === 1;
    // Page count, customer rows, summary and the whole showroom roster come from ONE
    // statement, so the full-history CTE is evaluated once (BUGB-15 / CRM-26). The
    // read-only repeatable-read transaction is kept as the snapshot guard.
    // DATE values are calendar labels: text only at the output boundary; qualification,
    // recency and ordering still compare database dates. Money is NUMERIC text.
    // Placeholders continue after the builder's own parameters, so a segment
    // threshold shifts them consistently; with none set these are $11 and $12.
    const pageParam = `$${query.params.length + 1}`;
    const sizeParam = `$${query.params.length + 2}`;
    /* inactivity_bucket (never purchased versus history unknown) is computed
       once on customer_rows by the builder, so the rows, the no-purchase
       counts and the history-age filter all read the same classification. */
    const historyConfig = query.historyConfig;
    const statement = `${query.sql}, ${pageWindowCte('filtered_customers', pageParam, sizeParam)}, paged AS (
        SELECT ROW_NUMBER() OVER (ORDER BY filtered_customers.last_observed_purchase DESC NULLS LAST,filtered_customers.unique_customer_id) AS sort_rank,
            unique_customer_id,customer_code,customer_name,branch_id,branch_code,branch_closed,
            history_since::text AS history_since,
            first_observed_purchase::text AS first_observed_purchase,last_observed_purchase::text AS last_observed_purchase,
            observed_bill_count,period_bill_count,period_gross::text AS period_gross,period_returns::text AS period_returns,
            period_net::text AS period_net,cohort,recency,inactivity_bucket
        FROM filtered_customers
        ORDER BY filtered_customers.last_observed_purchase DESC NULLS LAST,filtered_customers.unique_customer_id
        LIMIT ${sizeParam}::int OFFSET ((SELECT page FROM page_window)-1)*${sizeParam}::int
    )${wholeReport ? `, showroom_rows AS (
        SELECT r.id AS branch_id,r.code,r.name,r.active_since::text AS active_since,r.closed,
            CASE WHEN r.active_since IS NULL THEN 'registered_not_trading' WHEN r.active_since>$2::date THEN 'not_yet_trading'
                WHEN o.observed_bills IS NULL THEN 'no_observed_source' ELSE 'observed_source' END AS coverage_state,
            o.observed_bills IS NOT NULL AS coverage,p.bill_count,p.net_amount::text AS net_amount,
            o.excluded_bills
        FROM roster r LEFT JOIN (SELECT branch_id,COUNT(*)::int AS observed_bills,
                COUNT(*) FILTER (WHERE purchase_date IS NULL OR invalid_lines>0 OR net_amount<=0)::int AS excluded_bills
                FROM observed_bills WHERE last_movement>=$1::date GROUP BY branch_id) o ON o.branch_id=r.id
            LEFT JOIN (SELECT branch_id,COUNT(*)::int AS bill_count,SUM(net_amount) AS net_amount
                FROM scoped_period_bills GROUP BY branch_id) p ON p.branch_id=r.id
    )` : ''}
    SELECT (SELECT total FROM page_window) AS total,(SELECT page FROM page_window) AS page,
        (SELECT COALESCE(jsonb_agg(to_jsonb(paged)-'sort_rank' ORDER BY paged.sort_rank),'[]'::jsonb) FROM paged) AS page_rows,
        ${wholeReport ? `(SELECT to_jsonb(summary_row) FROM (SELECT COUNT(*)::int AS eligible_bills,
            COUNT(DISTINCT unique_customer_id)::int AS purchasing_customers,
            COUNT(*) FILTER (WHERE link_state='unlinked')::int AS unlinked_bills,
            COUNT(*) FILTER (WHERE link_state='ambiguous')::int AS ambiguous_bills,
            -- U205: bills a current manual link gives a customer, and source-linked bills a current
            -- 'unlink' removed (these are also counted in unlinked_bills). Null without link storage.
            ${linkOverrides ? "COUNT(*) FILTER (WHERE link_state='manual')::int" : 'NULL::int'} AS manually_linked_bills,
            ${linkOverrides ? "COUNT(*) FILTER (WHERE link_override='unlink' AND source_link_state='direct')::int" : 'NULL::int'} AS manually_unlinked_bills,
            SUM(gross_amount)::text AS gross_amount,SUM(return_amount)::text AS return_amount,SUM(net_amount)::text AS net_amount,
            (SUM(net_amount) FILTER (WHERE reconciliation_cohort='new'))::text AS new_net,
            (SUM(net_amount) FILTER (WHERE reconciliation_cohort='existing'))::text AS existing_net,
            (SUM(net_amount) FILTER (WHERE reconciliation_cohort='unknown' AND ${isLinkedSql('link_state', linkOverrides)}))::text AS unknown_linked_net,
            (SUM(net_amount) FILTER (WHERE ${notLinkedSql('link_state', linkOverrides)}))::text AS unlinked_net,
            (SUM(net_amount)/NULLIF(COUNT(*),0))::text AS average_bill_value,
            COUNT(*) FILTER (WHERE reconciliation_cohort='new')::int AS new_bills,
            COUNT(DISTINCT unique_customer_id) FILTER (WHERE reconciliation_cohort='new')::int AS new_customers,
            COUNT(DISTINCT unique_customer_id) FILTER (WHERE reconciliation_cohort='existing')::int AS existing_customers,
            COUNT(DISTINCT unique_customer_id) FILTER (WHERE reconciliation_cohort='unknown')::int AS unknown_customers,
            (SELECT COUNT(*)::int FROM filtered_customers WHERE period_bill_count>1) AS repeat_customers
            FROM scoped_period_bills) summary_row)` : 'NULL::jsonb'} AS summary,
        ${wholeReport ? `(SELECT to_jsonb(no_purchase) FROM (SELECT
            COUNT(*) FILTER (WHERE inactivity_bucket='never_purchased')::int AS never_purchased_customers,
            COUNT(*) FILTER (WHERE inactivity_bucket='history_unknown')::int AS history_unknown_customers
            FROM filtered_customers WHERE last_observed_purchase IS NULL) no_purchase)` : 'NULL::jsonb'} AS no_purchase,
        -- Where the scope's available history starts: the earliest and latest opening among its
        -- trading showrooms. "New within available history" is labelled with these dates.
        ${wholeReport ? `(SELECT to_jsonb(history) FROM (SELECT MIN(active_since)::text AS history_start,MAX(active_since)::text AS history_start_latest
            FROM roster WHERE active_since<=$2::date) history)` : 'NULL::jsonb'} AS history,
        ${wholeReport
        ? '(SELECT COALESCE(jsonb_agg(to_jsonb(showroom_rows) ORDER BY showroom_rows.code,showroom_rows.branch_id),\'[]\'::jsonb) FROM showroom_rows)'
        : 'NULL::jsonb'} AS showrooms`;
    const data = await readOnlySnapshot(async (connection) => (
        await connection.query(statement, [...query.params, requested.page, pageSize])).rows[0] || {});
    const total = Number(data.total || 0);
    const page = Number(data.page || 1);
    return { rows: data.page_rows || [], total, page, perPage: pageSize, pages: Math.ceil(total / pageSize),
        /* A later export page carries its rows only: the report-wide figures
           came with page 1 and are null here, never an empty object that would
           read as zeros. */
        summary: wholeReport ? {
            ...(data.summary || {}),
            ...(data.no_purchase || {}),
            history_start: data.history?.history_start ?? null,
            history_start_latest: data.history?.history_start_latest ?? null,
            /* New to the business stays unavailable: showroom customer IDs are not merged. */
            verified_new_customers: null,
        } : null,
        showrooms: wholeReport ? (data.showrooms || []) : null,
        export: exporting,
        page_scope: wholeReport ? 'whole_report' : 'rows_only',
        range: query.range, filters: query.filters, thresholds: query.thresholds, timezone: 'Asia/Kolkata',
        coverage: { lifetime: 'unverified', posted_or_void_status: 'source_unavailable',
            true_new_classification: 'new_within_available_history', new_definition: NEW_CUSTOMER_BASIS,
            new_to_business: 'unavailable_showroom_ids_not_merged',
            never_purchased: historyConfig.state === 'configured'
                ? 'configured_history_start_with_complete_heal_coverage' : `sales_history_start_${historyConfig.state}`,
            sales_history_start: historyConfig.configured, sales_history_start_state: historyConfig.state,
            // U214: the "Never purchased" history-age filter is refused (400) until the start is configured.
            never_purchased_filter: historyConfig.state === 'configured' ? 'available' : 'history_start_not_set',
            cross_showroom_identity: 'not_merged', unlinked_in_scope: query.includeUnlinked,
            date_basis: 'positive_sale_date_with_linked_returns_through_period_end',
            financial_basis: 'observed_sale_line_value_including_tax', source_history: 'available_imported_records',
            closed_showrooms: 'retained_in_results',
            link_basis: linkOverrides ? 'source_links_then_current_manual_overrides' : 'source_links_only' } };
}

export async function customerMisBills(options = {}) {
    buildCustomerMisQuery(options);
    if (!isCustomerKey(String(options.customerId || ''))) fail('Choose a valid customer.');
    const { value, links } = await withMisLinks((linkOverrides) => customerMisBillsWith(options, linkOverrides));
    return { ...value, link_overrides: links };
}

async function customerMisBillsWith(options, linkOverrides) {
    const query = buildCustomerMisQuery({ ...options, linkOverrides });
    const key = String(options.customerId || '');
    const requested = operationalPagination({ page: options.page });
    // Count and page rows in one statement inside a read-only snapshot.
    const keyParam = `$${query.params.length + 1}`;
    const pageParam = `$${query.params.length + 2}`;
    const sizeParam = `$${query.params.length + 3}`;
    const statement = `${query.sql}, customer_bills AS (
        SELECT * FROM scoped_period_bills WHERE unique_customer_id=${keyParam}
    ), ${pageWindowCte('customer_bills', pageParam, sizeParam)}, paged AS (
        SELECT ROW_NUMBER() OVER (ORDER BY customer_bills.purchase_date DESC,customer_bills.unique_bill_id) AS sort_rank,
            unique_bill_id,branch_id,invoice_no,purchase_date::text AS purchase_date,
            last_movement::text AS last_movement,gross_amount::text AS gross_amount,return_amount::text AS return_amount,
            invalid_lines,net_amount::text AS net_amount,unique_customer_id,link_state,reconciliation_cohort
        FROM customer_bills
        ORDER BY customer_bills.purchase_date DESC,customer_bills.unique_bill_id
        LIMIT ${sizeParam}::int OFFSET ((SELECT page FROM page_window)-1)*${sizeParam}::int
    )
    SELECT (SELECT total FROM page_window) AS total,(SELECT page FROM page_window) AS page,
        (SELECT COALESCE(jsonb_agg(to_jsonb(paged)-'sort_rank' ORDER BY paged.sort_rank),'[]'::jsonb) FROM paged) AS page_rows`;
    const data = await readOnlySnapshot(async (connection) => (
        await connection.query(statement, [...query.params, key, requested.page, PAGINATION_PAGE_SIZE])).rows[0] || {});
    const total = Number(data.total || 0);
    return { rows: data.page_rows || [], total, page: Number(data.page || 1), perPage: PAGINATION_PAGE_SIZE,
        pages: Math.ceil(total / PAGINATION_PAGE_SIZE) };
}

/* ─── Segment records, breakdowns and Kitty MIS (CRM-22, CRM-24) ───────── */

/**
 * Bills in the applied scope that belong to no single customer: 'unlinked'
 * (no customer key on the payment documents) or 'ambiguous' (several name a
 * different customer). Their count is exactly summary.unlinked_bills +
 * summary.ambiguous_bills of the same scope, which is what makes the
 * reconciliation row drillable.
 *
 * A customer-level filter (cohort, recency, search or a segment threshold)
 * cannot match an identity-less bill, so those scopes hold none and the
 * response says so through basis.in_scope rather than pretending to be empty.
 *
 * With link storage (U205) a manually linked bill is linked and leaves this
 * list; a source-linked bill a current 'unlink' removed is 'unlinked' here.
 */
export async function customerMisUnlinkedBills(options = {}) {
    buildCustomerMisQuery(options);
    const { value, links } = await withMisLinks((linkOverrides) => customerMisUnlinkedBillsWith(options, linkOverrides));
    return { ...value, basis: { ...value.basis, link_overrides: links } };
}

async function customerMisUnlinkedBillsWith(options, linkOverrides) {
    const query = buildCustomerMisQuery({ ...options, linkOverrides });
    const requested = operationalPagination({ page: options.page });
    const pageParam = `$${query.params.length + 1}`;
    const sizeParam = `$${query.params.length + 2}`;
    const statement = `${query.sql}, unlinked_period_bills AS (
        SELECT * FROM scoped_period_bills WHERE ${notLinkedSql('link_state', linkOverrides)}
    ), ${pageWindowCte('unlinked_period_bills', pageParam, sizeParam)}, paged AS (
        SELECT ROW_NUMBER() OVER (ORDER BY unlinked_period_bills.purchase_date DESC,unlinked_period_bills.unique_bill_id) AS sort_rank,
            unique_bill_id,branch_id,invoice_no,purchase_date::text AS purchase_date,
            last_movement::text AS last_movement,gross_amount::text AS gross_amount,
            return_amount::text AS return_amount,net_amount::text AS net_amount,link_state
        FROM unlinked_period_bills
        ORDER BY unlinked_period_bills.purchase_date DESC,unlinked_period_bills.unique_bill_id
        LIMIT ${sizeParam}::int OFFSET ((SELECT page FROM page_window)-1)*${sizeParam}::int
    )
    SELECT (SELECT total FROM page_window) AS total,(SELECT page FROM page_window) AS page,
        (SELECT COALESCE(jsonb_agg(to_jsonb(paged)-'sort_rank' ORDER BY paged.sort_rank),'[]'::jsonb) FROM paged) AS page_rows,
        (SELECT to_jsonb(totals) FROM (SELECT
            COUNT(*) FILTER (WHERE link_state='unlinked')::int AS unlinked_bills,
            COUNT(*) FILTER (WHERE link_state='ambiguous')::int AS ambiguous_bills,
            -- U205, as in the report summary: bills of this scope a current manual link gave a
            -- customer (so they are not listed here), and listed bills a current 'unlink' removed
            -- from their source customer. Null without link storage, never 0.
            ${linkOverrides ? "(SELECT COUNT(*) FROM scoped_period_bills WHERE link_state='manual')::int" : 'NULL::int'} AS manually_linked_bills,
            ${linkOverrides ? "COUNT(*) FILTER (WHERE link_override='unlink' AND source_link_state='direct')::int" : 'NULL::int'} AS manually_unlinked_bills,
            SUM(gross_amount)::text AS gross_amount,SUM(return_amount)::text AS return_amount,
            SUM(net_amount)::text AS net_amount FROM unlinked_period_bills) totals) AS summary`;
    const data = await readOnlySnapshot(async (connection) => (
        await connection.query(statement, [...query.params, requested.page, PAGINATION_PAGE_SIZE])).rows[0] || {});
    const total = Number(data.total || 0);
    return { rows: data.page_rows || [], total, page: Number(data.page || 1), perPage: PAGINATION_PAGE_SIZE,
        pages: Math.ceil(total / PAGINATION_PAGE_SIZE), summary: data.summary || {},
        range: query.range, filters: query.filters, timezone: 'Asia/Kolkata',
        basis: { link_state: 'payment_document_customer_keys', in_scope: query.includeUnlinked } };
}

export const BREAKDOWN_DIMENSIONS = Object.freeze(['category', 'payment_mode', 'salesperson', 'showroom']);
/* dimension=all (U215): every breakdown above from ONE statement in one
   read-only snapshot, so the screen fetches once and switches on the client. */
export const ALL_BREAKDOWNS = 'all';
/* payments.v_bill_net payment-mode columns. These are recorded payment-mode
   movements on a bill's own documents, NOT receipts within the period. */
const PAYMENT_MODES = Object.freeze([
    ['cash', 'Cash'], ['cc', 'Card'], ['upi', 'UPI'], ['neft', 'NEFT'], ['cheque', 'Cheque'], ['app', 'App'],
    ['cn', 'Credit note'], ['credit', 'Credit'], ['adv', 'Advance'], ['bok', 'Booking'], ['coa', 'Customer account'],
    ['gep', 'Gold exchange'], ['sep', 'Silver exchange'], ['grn', 'Goods return'], ['ibt', 'Inter-branch'], ['sls', 'Sales'],
]);

/* Sale lines reduced to ONE row per (bill, key) before they meet the bill
   list, so a bill never multiplies by its line count and the key values of a
   multi-key bill sum back to that bill's own gross, returns and net. The
   window and roster bounds are the source_bills bounds, so the same lines
   qualify. One grouped pass, then a hash join — never a per-row LATERAL over
   sales.v_transactions.
   The semi-join on scoped_period_bills bounds that pass to the bills already
   in scope instead of all available history. It cannot change a value: the
   join below keeps only those bills anyway, and every line of an in-scope
   bill — including a later return — still qualifies, because the bill key,
   not the date, is what is bounded. */
/* A single breakdown keeps its CTE names (bill_lines, dimension_rows);
   dimension=all prefixes them with each dimension's name. */
const linesCte = (name) => (name === 'dimension' ? 'bill_lines' : `${name}_lines`);
const lineGrainDimension = (keyExpr, name = 'dimension') => `${linesCte(name)} AS (
        SELECT s.unique_bill_id,${keyExpr} AS key,
            SUM(CASE WHEN s.qty>0 THEN s.finalsalepricewithtax ELSE 0 END)::numeric AS gross_amount,
            SUM(CASE WHEN s.qty<0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END)::numeric AS return_amount,
            SUM(GREATEST(COALESCE(s.qty,0),0))::int AS pieces
        FROM sales.v_transactions s JOIN roster r ON r.id=s._branch_id
        WHERE r.active_since IS NOT NULL AND s.sale_date>=r.active_since AND s.sale_date<=$2::date
            AND NULLIF(TRIM(s.invno),'') IS NOT NULL
            AND s.unique_bill_id IN (SELECT unique_bill_id FROM scoped_period_bills)
        GROUP BY 1,2
    ), ${name}_rows AS (
        SELECT l.key,FALSE AS closed,TRUE AS coverage,
            COUNT(DISTINCT b.unique_bill_id)::int AS bill_count,
            COUNT(DISTINCT b.unique_customer_id)::int AS customer_count,
            SUM(l.gross_amount)::text AS gross_amount,
            SUM(l.return_amount)::text AS return_amount,
            (SUM(l.gross_amount)-SUM(l.return_amount))::text AS net_amount,
            SUM(l.pieces)::int AS pieces,
            (SUM(l.gross_amount)-SUM(l.return_amount)) AS sort_value
        FROM scoped_period_bills b JOIN ${linesCte(name)} l ON l.unique_bill_id=b.unique_bill_id
        GROUP BY l.key
    )`;

/* Every roster showroom stays a row: one with no bills in scope is coverage
   false ("no data"), never an invented zero (roster rule 27/28). */
const showroomDimension = (name = 'dimension') => `${name}_rows AS (
        SELECT r.code AS key,r.closed,(COUNT(b.unique_bill_id)>0) AS coverage,
            COUNT(b.unique_bill_id)::int AS bill_count,
            COUNT(DISTINCT b.unique_customer_id)::int AS customer_count,
            SUM(b.gross_amount)::text AS gross_amount,
            SUM(b.return_amount)::text AS return_amount,
            SUM(b.net_amount)::text AS net_amount,
            NULL::int AS pieces,
            SUM(b.net_amount) AS sort_value
        FROM roster r LEFT JOIN scoped_period_bills b ON b.branch_id=r.id
        GROUP BY r.id,r.code,r.closed
    )`;

/* One v_bill_net row per bill (its unique index), joined to a bill-grain
   list: the mode sums cannot multiply with the line count.
   This is an ungrouped aggregate, so it always returns exactly one row, even
   when no bill in scope has a v_bill_net row: a mode whose SUM is NULL has no
   recorded movement at all and is reported as coverage false ("No data"),
   never as a zero. bill_count says how many of the scope's bills the matview
   actually covered, and is rendered against eligible_bills. */
const paymentDimension = (name = 'dimension') => `${name}_rows AS (
        SELECT COUNT(*)::int AS bill_count,
            ${PAYMENT_MODES.map(([code]) => `SUM(n.net_${code})::text AS amount_${code},COUNT(*) FILTER (WHERE COALESCE(n.net_${code},0)<>0)::int AS bills_${code}`).join(',\n            ')}
        FROM scoped_period_bills b JOIN payments.v_bill_net n ON n.unique_bill_id=b.unique_bill_id
    )`;

/**
 * Customer MIS breakdowns, all built on the same applied scope as the report.
 * `dimension` chooses the rows; the monthly returns trend and the
 * first-observed / repeat split ride along because both are bill-grain reads
 * of the scope the caller already paid for.
 *
 * - category / salesperson: line-grain, reduced per bill first (no fan-out).
 * - payment_mode: one payments.v_bill_net row per bill, labelled as recorded
 *   payment-mode movements rather than receipts.
 * - showroom: the whole roster, with coverage instead of zeros.
 */
const SALESPERSON_KEY = "COALESCE(NULLIF(TRIM(s.rso_name),''),'Not recorded')";
const CATEGORY_KEY = "COALESCE(NULLIF(TRIM(s._main_category),''),'others')";
const dimensionCteOf = (dimension, name = 'dimension') => {
    if (dimension === 'showroom') return showroomDimension(name);
    if (dimension === 'payment_mode') return paymentDimension(name);
    return lineGrainDimension(dimension === 'salesperson' ? SALESPERSON_KEY : CATEGORY_KEY, name);
};
/* The JSON of one dimension's rows CTE (`${name}_rows`). */
const dimensionJson = (dimension, name = 'dimension') => (dimension === 'payment_mode'
    ? `(SELECT to_jsonb(${name}_rows) FROM ${name}_rows)`
    : `(SELECT COALESCE(jsonb_agg(to_jsonb(${name}_rows)-'sort_value'
            ORDER BY ${dimension === 'showroom' ? `${name}_rows.key` : `${name}_rows.sort_value DESC NULLS LAST,${name}_rows.key`}),'[]'::jsonb)
            FROM ${name}_rows)`);
/* Payment modes arrive as one row of per-mode sums; every mode becomes a row. */
const paymentRows = (modes) => PAYMENT_MODES.map(([code, label]) => {
    /* No recorded movement is not a zero: a mode the matview never carried
       for this scope reads "No data", exactly as a showroom with no bills does. */
    const amount = modes ? modes[`amount_${code}`] ?? null : null;
    return {
        key: code,
        label,
        bill_count: amount === null ? null : Number(modes[`bills_${code}`] || 0),
        net_amount: amount,
        coverage: amount !== null,
    };
});
const BREAKDOWN_BASIS = Object.freeze({
    category: 'observed_sale_line_value_including_tax',
    payment_mode: 'recorded payment-mode movements, not receipts',
    salesperson: 'bill value split across RSOs by line value only',
    bill_type: 'first_observed_bill is the customer earliest qualifying purchase in all available history',
});

export async function customerMisBreakdown(options = {}) {
    const dimension = String(options.dimension || 'category');
    if (dimension !== ALL_BREAKDOWNS && !BREAKDOWN_DIMENSIONS.includes(dimension)) fail('Choose a supported breakdown.');
    buildCustomerMisQuery(options);
    const { value, links } = await withMisLinks((linkOverrides) => customerMisBreakdownWith(options, dimension, linkOverrides));
    return { ...value, basis: { ...value.basis, link_overrides: links } };
}

async function customerMisBreakdownWith(options, dimension, linkOverrides) {
    const query = buildCustomerMisQuery({ ...options, linkOverrides });
    const all = dimension === ALL_BREAKDOWNS;
    const dimensionCte = all
        ? BREAKDOWN_DIMENSIONS.map((each) => dimensionCteOf(each, each)).join(', ')
        : dimensionCteOf(dimension);
    /* A customer's first observed bill is their earliest qualifying purchase;
       every later bill in the period is a repeat. Only linked bills (direct,
       or manual with link storage) carry a customer, so first + repeat net
       equals the linked net. */
    const statement = `${query.sql}, ${dimensionCte}, typed_bills AS (
        SELECT b.gross_amount,b.return_amount,b.net_amount,
            CASE WHEN b.purchase_date=h.first_observed_purchase
                  AND ROW_NUMBER() OVER (PARTITION BY b.unique_customer_id ORDER BY b.purchase_date,b.unique_bill_id)=1
                 THEN 'first_observed_bill' ELSE 'repeat_bill' END AS bill_type
        FROM scoped_period_bills b JOIN customer_history h ON h.unique_customer_id=b.unique_customer_id
        WHERE b.unique_customer_id IS NOT NULL
    ), bill_type_rows AS (
        SELECT bill_type,COUNT(*)::int AS bill_count,SUM(gross_amount)::text AS gross_amount,
            SUM(return_amount)::text AS return_amount,SUM(net_amount)::text AS net_amount
        FROM typed_bills GROUP BY bill_type
    ), returns_trend AS (
        SELECT to_char(date_trunc('month',purchase_date),'YYYY-MM') AS month,
            COUNT(*)::int AS bill_count,
            COUNT(*) FILTER (WHERE return_amount>0)::int AS bills_with_return,
            SUM(gross_amount)::text AS gross_amount,SUM(return_amount)::text AS return_amount,
            SUM(net_amount)::text AS net_amount
        FROM scoped_period_bills WHERE purchase_date IS NOT NULL GROUP BY 1
    ), scope_counts AS (
        -- The denominator every coverage figure is read against: the eligible
        -- bills of this applied scope, counted in the same snapshot.
        SELECT COUNT(*)::int AS eligible_bills FROM scoped_period_bills
    )
    SELECT ${all
        ? BREAKDOWN_DIMENSIONS.map((each) => `${dimensionJson(each, each)} AS ${each}`).join(',\n        ')
        : `${dimensionJson(dimension)} AS ${dimension === 'payment_mode' ? 'modes' : 'rows'}`},
        (SELECT COALESCE(jsonb_agg(to_jsonb(bill_type_rows) ORDER BY bill_type_rows.bill_type),'[]'::jsonb) FROM bill_type_rows) AS bill_types,
        (SELECT COALESCE(jsonb_agg(to_jsonb(returns_trend) ORDER BY returns_trend.month),'[]'::jsonb) FROM returns_trend) AS returns_trend,
        (SELECT eligible_bills FROM scope_counts) AS eligible_bills`;
    const data = await readOnlySnapshot(async (connection) => (
        await connection.query(statement, query.params)).rows[0] || {});
    const shared = {
        bill_types: data.bill_types || [],
        returns_trend: data.returns_trend || [],
        eligible_bills: Number(data.eligible_bills || 0),
        range: query.range,
        filters: query.filters,
        timezone: 'Asia/Kolkata',
        basis: { ...BREAKDOWN_BASIS, link_basis: linkOverrides ? 'source_links_then_current_manual_overrides' : 'source_links_only' },
    };
    const view = (each, raw) => (each === 'payment_mode'
        ? { dimension: each, rows: paymentRows(raw || null), bills_matched: raw ? Number(raw.bill_count || 0) : null }
        : { dimension: each, rows: raw || [], bills_matched: null });
    if (all) {
        /* The four breakdowns of one snapshot, each shaped like a single-dimension answer. */
        return { dimension, breakdowns: Object.fromEntries(BREAKDOWN_DIMENSIONS.map((each) => [each, view(each, data[each])])), ...shared };
    }
    return { ...view(dimension, dimension === 'payment_mode' ? data.modes : data.rows), ...shared };
}

/**
 * Kitty MIS for the applied showrooms and period. Counts come from the live
 * Kitty account snapshot (kitty.scheme_customer_accounts), so they are
 * account states, not a collection ledger: money movement, redemption and
 * Kitty-linked sales have no source and are returned null with an explicit
 * basis rather than a zero.
 */
export async function customerMisKitty(options = {}) {
    const { user, from, to, branchIds } = options;
    assertCustomerAnalyticsAccess(user);
    const end = validMisDate(to || todayIST());
    const start = validMisDate(from || `${end.slice(0, 7)}-01`);
    if (start > end || end > todayIST()) fail('Report dates must be in order and cannot extend into the future.');
    const ids = (Array.isArray(branchIds) ? branchIds : String(branchIds || '').split(','))
        .filter((value) => value !== '').map(Number);
    if (ids.some((value) => !Number.isSafeInteger(value) || value <= 0)) fail('Choose valid showrooms.');
    const statement = `WITH roster AS (
        -- HISTORICAL join: no is_active filter, so a showroom deactivated after
        -- trading keeps its Kitty history in a past period, labelled closed
        -- (owner decision 14-Sep-2026, batch 7). Selectors read is_active=TRUE.
        SELECT id,code,name,active_since,(is_active IS NOT TRUE) AS closed FROM core.v_active_branches
        WHERE cardinality($3::int[])=0 OR id=ANY($3::int[])
    ), flagged AS (
        SELECT r.id AS branch_id,r.code AS branch_code,r.closed AS closed_showroom,k.source_record_key,
            COALESCE(NULLIF(TRIM(k.rso_name),''),'Not recorded') AS rso_name,k.rso_emp_code,
            (k.enrollment_date BETWEEN $1::date AND $2::date) AS opened_in_period,
            (k.seen_now AND UPPER(TRIM(COALESCE(k.group_status,'')))='ACTIVE') AS active_now,
            (k.seen_now AND COALESCE(k.pending_installments,0)>0) AS pending_now,
            (k.maturity_date >= $2::date AND k.maturity_date <= ($2::date + 30)) AS maturing_soon,
            (k.account_close_date BETWEEN $1::date AND $2::date) AS closed_in_period
        FROM kitty.scheme_customer_accounts k JOIN roster r ON r.id=k._branch_id
    ), counters AS (
        -- active_now, with_pending_installments and maturing_next_30_days are
        -- PRESENT-tense figures read from a historical roster, so they keep
        -- accounts of showrooms that no longer trade. Each one is paired with
        -- its closed-showroom count, so a reader of "Active now 30" can see
        -- how many of those accounts sit in a closed showroom.
        SELECT COUNT(*)::int AS accounts_seen,
            COUNT(*) FILTER (WHERE opened_in_period)::int AS accounts_opened,
            COUNT(*) FILTER (WHERE active_now)::int AS active_now,
            COUNT(*) FILTER (WHERE pending_now)::int AS with_pending_installments,
            COUNT(*) FILTER (WHERE maturing_soon)::int AS maturing_next_30_days,
            COUNT(*) FILTER (WHERE closed_in_period)::int AS closed_in_period,
            COUNT(*) FILTER (WHERE closed_showroom)::int AS accounts_in_closed_showrooms,
            COUNT(*) FILTER (WHERE active_now AND closed_showroom)::int AS active_now_closed_showrooms,
            COUNT(*) FILTER (WHERE pending_now AND closed_showroom)::int AS with_pending_installments_closed_showrooms,
            COUNT(*) FILTER (WHERE maturing_soon AND closed_showroom)::int AS maturing_next_30_days_closed_showrooms
        FROM flagged
    ), showroom_rows AS (
        SELECT r.id AS branch_id,r.code,r.name,r.active_since::text AS active_since,r.closed,
            (COUNT(f.source_record_key)>0) AS coverage,
            COUNT(f.source_record_key)::int AS accounts_seen,
            COUNT(*) FILTER (WHERE f.opened_in_period)::int AS accounts_opened,
            COUNT(*) FILTER (WHERE f.active_now)::int AS active_now,
            COUNT(*) FILTER (WHERE f.pending_now)::int AS with_pending_installments,
            COUNT(*) FILTER (WHERE f.maturing_soon)::int AS maturing_next_30_days,
            COUNT(*) FILTER (WHERE f.closed_in_period)::int AS closed_in_period
        FROM roster r LEFT JOIN flagged f ON f.branch_id=r.id
        GROUP BY r.id,r.code,r.name,r.active_since,r.closed
    ), rso_rows AS (
        SELECT rso_name,rso_emp_code,branch_code,
            COUNT(*)::int AS accounts_seen,
            COUNT(*) FILTER (WHERE opened_in_period)::int AS accounts_opened,
            COUNT(*) FILTER (WHERE active_now)::int AS active_now,
            COUNT(*) FILTER (WHERE pending_now)::int AS with_pending_installments,
            COUNT(*) FILTER (WHERE maturing_soon)::int AS maturing_next_30_days,
            COUNT(*) FILTER (WHERE closed_in_period)::int AS closed_in_period
        FROM flagged GROUP BY rso_name,rso_emp_code,branch_code
    )
    SELECT (SELECT to_jsonb(counters) FROM counters) AS summary,
        (SELECT COALESCE(jsonb_agg(to_jsonb(showroom_rows) ORDER BY showroom_rows.code,showroom_rows.branch_id),'[]'::jsonb) FROM showroom_rows) AS showrooms,
        (SELECT COALESCE(jsonb_agg(to_jsonb(rso_rows) ORDER BY rso_rows.accounts_seen DESC,rso_rows.rso_name),'[]'::jsonb) FROM rso_rows) AS rsos`;
    const data = await readOnlySnapshot(async (connection) => (
        await connection.query(statement, [start, end, [...new Set(ids)]])).rows[0] || {});
    return {
        summary: { ...(data.summary || {}), collections: null, redemption: null, linked_sales: null },
        showrooms: data.showrooms || [],
        rsos: data.rsos || [],
        range: { from: start, to: end },
        filters: { branchIds: [...new Set(ids)] },
        timezone: 'Asia/Kolkata',
        coverage: {
            account_state: 'live_source_snapshot',
            collections: 'ledger_unavailable',
            redemption: 'ledger_unavailable',
            linked_sales: 'ledger_unavailable',
            active_definition: 'seen_now AND group_status ACTIVE',
            maturing_window: `${end} to ${end} + 30 days`,
            closed_showrooms: 'retained_in_results',
            now_figures: 'present-tense counts include accounts of closed showrooms; the *_closed_showrooms counts name how many',
        },
    };
}
