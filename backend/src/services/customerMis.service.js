/* Customer MIS is a CEO-only reader. Facts are reduced to one customer before
   joining so receipt, bill-line and account multiplicity cannot inflate sales. */
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

export const CUSTOMER_MIS_SEGMENTS = [
    'new_registration', 'existing_registration', 'registration_unknown',
    'first_time_buyer', 'existing_buyer', 'no_purchase', 'unknown_purchase', 'active_kitty', 'kitty_only',
];

const invalid = (message, status = 400) => {
    const error = new Error(message);
    error.status = status;
    throw error;
};
const todayIST = (now) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
}).format(now);
const realDate = (value, label) => {
    const text = String(value || '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return invalid(`${label} must be a valid YYYY-MM-DD date.`);
    const [, year, month, day] = match.map(Number);
    if (year < 1900 || month < 1 || month > 12 || day < 1
        || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
        return invalid(`${label} must be a valid YYYY-MM-DD date.`);
    }
    return text;
};
const positiveInteger = (value, label, fallback = null) => {
    if (value == null || value === '') return fallback;
    if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))
        || Number(value) > 2147483647) {
        return invalid(`${label} must be a positive integer.`);
    }
    return Number(value);
};

/* A typed identifier is matched literally: % and _ are characters a customer
   can actually have in a name, not wildcards the operator asked for. */
const likeTerm = (value, max = 100) => {
    const text = String(value ?? '').trim().slice(0, max);
    return text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
};

export const CUSTOMER_MIS_COVERAGE_FILTERS = Object.freeze([
    'complete', 'incomplete', 'financial_incomplete', 'kitty_incomplete',
]);

export const parseMisFilters = ({
    from, to, branchId, branchIds, rso, q, segment, page,
    customerId, customerName, mobile, billNo, kittyAccountNo, coverage,
    now = new Date(),
} = {}) => {
    const today = todayIST(now);
    const [year, month] = today.split('-').map(Number);
    const start = realDate(from || `${month >= 4 ? year : year - 1}-04-01`, 'from');
    const end = realDate(to || today, 'to');
    if (start > end) invalid('from must be on or before to.');
    if (end > today) invalid('to cannot be after today.');
    const selectedSegment = String(segment || '').trim();
    if (selectedSegment && selectedSegment !== 'all' && !CUSTOMER_MIS_SEGMENTS.includes(selectedSegment)) {
        invalid('Invalid customer segment.');
    }
    const coverageText = String(coverage || '').trim();
    if (coverageText && coverageText !== 'all' && !CUSTOMER_MIS_COVERAGE_FILTERS.includes(coverageText)) {
        invalid('Invalid coverage filter.');
    }
    const selectedCoverage = coverageText && coverageText !== 'all' ? coverageText : null;
    /* RSO is a multi-selection, like showrooms. A single value keeps working;
       "unassigned" stays a first-class choice rather than a missing value. */
    const rsoText = String(rso ?? '').trim();
    const selectedRsos = rsoText ? [...new Set(rsoText.split(',').map((value) => {
        const entry = value.trim();
        if (!entry) invalid('rso must contain only employee codes or "unassigned".');
        if (entry !== 'unassigned') positiveInteger(entry, 'rso');
        return entry;
    }))] : null;
    // An explicit multi-selection takes precedence, including empty = All.
    const branchSelection = branchIds == null ? positiveInteger(branchId, 'branchId') : branchIds;
    const branchText = String(branchSelection ?? '').trim();
    const selectedBranches = branchText ? [...new Set(branchText.split(',').map((value) => {
        if (!value.trim()) invalid('branchIds must contain only positive integers.');
        return positiveInteger(value.trim(), 'branchIds');
    }))] : null;
    return {
        from: start, to: end, today,
        branchId: selectedBranches?.length === 1 ? selectedBranches[0] : null,
        branchIds: selectedBranches,
        rso: selectedRsos,
        // The combined box stays: it is how the owner searches when unsure
        // which identifier they have. The five below narrow one field each.
        search: likeTerm(q),
        /* Customer ID is an identifier, not a phrase: "407" means customer 407
           (in every showroom that has one), never 1407 or 4070. Name, mobile,
           bill and kitty stay contains-matches because an operator rarely has
           the whole value to hand. */
        customerId: String(customerId ?? '').trim().slice(0, 64) || null,
        customerName: likeTerm(customerName),
        mobile: likeTerm(mobile, 32),
        billNo: likeTerm(billNo, 64),
        kittyAccountNo: likeTerm(kittyAccountNo, 64),
        coverage: selectedCoverage,
        segment: selectedSegment === 'all' ? '' : selectedSegment,
        page: positiveInteger(page, 'page', 1),
    };
};

/* Positional binding shared by the paged reader and the export cursor, so the
   two can never drift apart on which filter sits at which placeholder. */
export const misFilterParams = (filters) => [
    filters.from, filters.to, filters.today, filters.branchIds, filters.rso,
    filters.search, filters.segment, filters.customerId, filters.customerName,
    filters.mobile, filters.billNo, filters.kittyAccountNo, filters.coverage,
];

const MIS_FACTS_SQL = `
/* customer-mis: shared filtered facts */
WITH roster AS MATERIALIZED (
    SELECT id, code, name, active_since
      FROM core.v_active_branches WHERE is_active=TRUE
),
kitty_source_coverage AS (
    SELECT COALESCE(BOOL_AND((ks.coverage_state='covered') IS TRUE),TRUE) AS complete
      FROM roster kr LEFT JOIN kitty.scheme_calling_branch_sync ks ON ks.branch_id=kr.id
     WHERE kr.active_since IS NOT NULL AND kr.active_since <= $3::date
       AND ($4::int[] IS NULL OR kr.id=ANY($4))
),
financial_branch_coverage AS MATERIALIZED (
    SELECT r.id,
           (r.active_since IS NOT NULL AND r.active_since <= $2::date
            AND p.days >= $2::date-GREATEST($1::date,r.active_since)+1
            AND s.days >= $2::date-GREATEST($1::date,r.active_since)+1) AS complete,
           (p.days>0 OR s.days>0) AS has_evidence
      FROM roster r
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS days FROM payments.branch_day_sync
          WHERE branch_code=r.code
            AND invoice_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date) p ON TRUE
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS days FROM sales.branch_day_sync
          WHERE branch_code=r.code
            AND sale_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date) s ON TRUE
),
financial_source_coverage AS (
    SELECT COUNT(*) > 0 AND COALESCE(BOOL_AND(fc.complete),FALSE) AS complete
      FROM roster r JOIN financial_branch_coverage fc ON fc.id=r.id
     WHERE r.active_since IS NOT NULL AND r.active_since <= $2::date
       AND ($4::int[] IS NULL OR r.id=ANY($4))
),
bill_facts AS MATERIALIZED (
    SELECT b.* FROM payments.v_bill_net b
      JOIN roster r ON r.id=b._branch_id
     WHERE r.active_since IS NOT NULL AND b.bill_first_date >= r.active_since
       AND b.bill_first_date <= $2::date
),
bills AS MATERIALIZED (
    SELECT unique_customer_id, MAX(_branch_id) AS branch_id,
           MAX(customer_id) AS customer_id, MAX(customer_name) AS customer_name,
           MAX(rso_name) AS rso_name, MAX(rso_emp_code) AS rso_emp_code,
           MIN(bill_first_date) FILTER (WHERE gross_invoice_amt > 0) AS first_purchase,
           MAX(bill_first_date) FILTER (WHERE gross_invoice_amt > 0) AS last_purchase,
           COUNT(DISTINCT unique_bill_id) FILTER (WHERE gross_invoice_amt > 0)::int AS lifetime_bills,
           COUNT(*) FILTER (WHERE bill_first_date >= $1::date)::int AS period_records,
           COUNT(DISTINCT unique_bill_id) FILTER (
               WHERE bill_first_date >= $1::date AND gross_invoice_amt > 0)::int AS period_bills,
           COALESCE(SUM(gross_invoice_amt) FILTER (WHERE bill_first_date >= $1::date),0) AS period_gross,
           COALESCE(SUM(sales_return_value) FILTER (WHERE bill_first_date >= $1::date),0) AS period_return,
           COALESCE(SUM(gross_invoice_amt - sales_return_value)
               FILTER (WHERE bill_first_date >= $1::date),0) AS period_net
      FROM bill_facts
     WHERE unique_customer_id IS NOT NULL AND customer_id IS NOT NULL
       AND customer_id <> ''
     GROUP BY unique_customer_id
),
account_facts AS MATERIALIZED (
    SELECT a.* FROM kitty.scheme_customer_accounts a
      JOIN roster r ON r.id=a._branch_id
     WHERE r.active_since IS NOT NULL AND r.active_since <= $3::date
       AND (a.enrollment_date IS NULL OR a.enrollment_date >= r.active_since)
),
accounts AS MATERIALIZED (
    SELECT _branch_id AS branch_id, customer_id,
           MAX(customer_name) AS customer_name, MAX(mobile_number) AS mobile,
           MAX(rso_name) AS rso_name, MAX(rso_emp_code) AS rso_emp_code,
           COUNT(*) FILTER (WHERE seen_now=TRUE AND is_actionable=TRUE)::int AS active_kitty_accounts,
           COUNT(*) FILTER (WHERE enrollment_date BETWEEN $1::date AND $2::date)::int AS new_kitty_accounts
      FROM account_facts GROUP BY _branch_id, customer_id
),
identities AS (
    SELECT c.unique_customer_id, c.customer_id, c.branch_id, c.customer_name,
           c.mobile, c.created_date, c.rso_name, c.rso_emp_code, FALSE AS missing_customer_master
      FROM crm.v_customers c JOIN roster r ON r.id=c.branch_id
    UNION ALL
    SELECT b.unique_customer_id, b.customer_id, b.branch_id, b.customer_name,
           NULL::text, NULL::date, b.rso_name, b.rso_emp_code, TRUE
      FROM bills b WHERE NOT EXISTS (
          SELECT 1 FROM crm.v_customers c WHERE c.unique_customer_id=b.unique_customer_id)
    UNION ALL
    SELECT a.branch_id::text || '/' || a.customer_id, a.customer_id, a.branch_id,
           a.customer_name, a.mobile, NULL::date, a.rso_name, a.rso_emp_code, TRUE
      FROM accounts a
     WHERE NOT EXISTS (SELECT 1 FROM crm.v_customers c
                        WHERE c.branch_id=a.branch_id AND c.customer_id=a.customer_id)
       AND NOT EXISTS (SELECT 1 FROM bills b
                        WHERE b.branch_id=a.branch_id AND b.customer_id=a.customer_id)
),
customer_facts AS MATERIALIZED (
    SELECT i.*, r.code AS branch_code, b.first_purchase, b.last_purchase,
           COALESCE(b.lifetime_bills,0) AS lifetime_bills,
           fc.complete AS financial_coverage,
           (COALESCE(b.period_records,0) > 0 OR fc.complete) AS financial_values_available,
           CASE WHEN b.period_records > 0 OR fc.complete THEN COALESCE(b.period_bills,0)
                ELSE NULL END AS period_bills,
           CASE WHEN b.period_records > 0 OR fc.complete THEN COALESCE(b.period_gross,0)
                ELSE NULL END AS period_gross,
           CASE WHEN b.period_records > 0 OR fc.complete THEN COALESCE(b.period_return,0)
                ELSE NULL END AS period_return,
           CASE WHEN b.period_records > 0 OR fc.complete THEN COALESCE(b.period_net,0)
                ELSE NULL END AS period_net,
           (k.coverage_state='covered') IS TRUE AS kitty_coverage,
           CASE WHEN k.coverage_state='covered' THEN COALESCE(a.active_kitty_accounts,0)
                ELSE NULL END AS active_kitty_accounts,
           CASE WHEN k.coverage_state='covered' THEN COALESCE(a.new_kitty_accounts,0)
                ELSE NULL END AS new_kitty_accounts,
           CASE WHEN i.created_date IS NULL OR i.created_date > $2::date
                     OR b.first_purchase < i.created_date THEN 'registration_unknown'
                WHEN i.created_date >= $1::date THEN 'new_registration'
                ELSE 'existing_registration' END AS registration_segment,
           CASE WHEN b.period_bills > 0 AND b.first_purchase >= $1::date THEN 'first_time_buyer'
                WHEN b.period_bills > 0 THEN 'existing_buyer'
                WHEN fc.complete THEN 'no_purchase'
                ELSE 'unknown_purchase' END AS buyer_segment
      FROM identities i JOIN roster r ON r.id=i.branch_id
      LEFT JOIN bills b ON b.unique_customer_id=i.unique_customer_id
      LEFT JOIN accounts a ON a.branch_id=i.branch_id AND a.customer_id=i.customer_id
      LEFT JOIN kitty.scheme_calling_branch_sync k ON k.branch_id=i.branch_id
      JOIN financial_branch_coverage fc ON fc.id=i.branch_id
     WHERE (i.created_date IS NULL OR i.created_date <= $2::date
            OR b.period_bills > 0 OR a.active_kitty_accounts > 0 OR a.new_kitty_accounts > 0)
),
filtered AS MATERIALIZED (
    SELECT f.* FROM customer_facts f
     WHERE ($4::int[] IS NULL OR f.branch_id=ANY($4))
       AND ($5::text[] IS NULL
            OR (f.rso_emp_code IS NULL AND 'unassigned'=ANY($5))
            OR f.rso_emp_code::text=ANY($5))
       AND ($6::text IS NULL OR f.customer_name ILIKE $6 OR f.mobile ILIKE $6
            OR f.customer_id ILIKE $6
            OR EXISTS (SELECT 1 FROM bill_facts sb
                        WHERE sb.unique_customer_id=f.unique_customer_id AND sb.invoice_no ILIKE $6)
            OR EXISTS (SELECT 1 FROM account_facts sa
                        WHERE sa._branch_id=f.branch_id AND sa.customer_id=f.customer_id
                          AND (sa.scheme_account_no ILIKE $6 OR sa.scheme_group_id ILIKE $6)))
       /* Field filters narrow ONE identifier each and AND together, so
          "customer 2215" and "bill 5911" means that customer on that bill. */
       AND ($8::text  IS NULL OR f.customer_id = $8)
       AND ($9::text  IS NULL OR f.customer_name ILIKE $9)
       AND ($10::text IS NULL OR f.mobile ILIKE $10)
       AND ($11::text IS NULL OR EXISTS (SELECT 1 FROM bill_facts sb
                        WHERE sb.unique_customer_id=f.unique_customer_id AND sb.invoice_no ILIKE $11))
       AND ($12::text IS NULL OR EXISTS (SELECT 1 FROM account_facts sa
                        WHERE sa._branch_id=f.branch_id AND sa.customer_id=f.customer_id
                          AND (sa.scheme_account_no ILIKE $12 OR sa.scheme_group_id ILIKE $12)))
       /* Coverage is reported everywhere but was not selectable, so the owner
          could see that some rows are incomplete without being able to list
          them. 'complete' means BOTH sources confirmed for this customer. */
       AND ($13::text IS NULL
            OR ($13='complete' AND f.financial_coverage AND f.kitty_coverage)
            OR ($13='incomplete' AND NOT (f.financial_coverage AND f.kitty_coverage))
            OR ($13='financial_incomplete' AND NOT f.financial_coverage)
            OR ($13='kitty_incomplete' AND NOT f.kitty_coverage))
       AND ($7::text='' OR f.registration_segment=$7 OR f.buyer_segment=$7
            OR ($7='active_kitty' AND f.active_kitty_accounts > 0)
            OR ($7='kitty_only' AND f.active_kitty_accounts > 0 AND f.lifetime_bills=0
                AND f.buyer_segment <> 'unknown_purchase'))
)
`;

const MIS_SQL = `
${MIS_FACTS_SQL},
totals AS (
    SELECT COUNT(*)::int AS total,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(period_gross) END AS gross_sales,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(period_return) END AS return_value,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(period_net) END AS net_sales,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(period_bills) END::int AS bill_count,
           CASE WHEN COUNT(*) FILTER (WHERE financial_values_available)=0
                     AND (COUNT(*) > 0 OR NOT (SELECT complete FROM financial_source_coverage)) THEN NULL
                ELSE COUNT(*) FILTER (WHERE period_bills > 0)::int END AS buyer_count,
           (SELECT complete FROM financial_source_coverage) AS financial_coverage_complete,
           COUNT(*) FILTER (WHERE NOT financial_coverage)::int AS financial_customers_with_missing_coverage,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM kitty_source_coverage)
                THEN 0 ELSE SUM(new_kitty_accounts) END::int AS kitty_new_accounts,
           CASE WHEN COUNT(*)=0 AND (SELECT complete FROM kitty_source_coverage)
                THEN 0 ELSE SUM(active_kitty_accounts) END::int AS kitty_active_accounts,
           CASE WHEN COUNT(*) FILTER (WHERE kitty_coverage)=0
                     AND (COUNT(*) > 0 OR NOT (SELECT complete FROM kitty_source_coverage)) THEN NULL
                ELSE COUNT(*) FILTER (WHERE active_kitty_accounts > 0 OR new_kitty_accounts > 0)::int
                END AS kitty_customers,
           (SELECT complete FROM kitty_source_coverage) AS kitty_coverage_complete,
           COUNT(*) FILTER (WHERE NOT kitty_coverage)::int AS kitty_customers_with_missing_coverage,
           COUNT(*) FILTER (WHERE missing_customer_master)::int AS missing_customer_masters
      FROM filtered
),
page_meta AS (
    SELECT total, GREATEST(1,CEIL(total::numeric / ${PAGINATION_PAGE_SIZE}))::int AS pages,
           LEAST($14::int,GREATEST(1,CEIL(total::numeric / ${PAGINATION_PAGE_SIZE})))::int AS page
      FROM totals
),
registration_labels(key,label,position) AS (VALUES
    ('new_registration','New registrations',1),
    ('existing_registration','Existing registrations',2),
    ('registration_unknown','Unknown / inconsistent registration',3)
),
buyer_labels(key,label,position) AS (VALUES
    ('first_time_buyer','First-time buyers in available history',1),
    ('existing_buyer','Existing buyers',2),
    ('no_purchase','No purchase in this period',3),
    ('unknown_purchase','Purchase evidence incomplete',4)
),
registration_totals AS (
    SELECT l.key,l.label,l.position,COUNT(f.unique_customer_id)::int AS customers,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_bills) END::int AS bills,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_gross) END AS gross,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_return) END AS returns,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_net) END AS net,
           CASE WHEN COUNT(f.unique_customer_id)=0 THEN (SELECT complete FROM financial_source_coverage)
                ELSE BOOL_AND(f.financial_coverage) END AS financial_coverage_complete
      FROM registration_labels l LEFT JOIN filtered f ON f.registration_segment=l.key
     GROUP BY l.key,l.label,l.position
),
buyer_totals AS (
    SELECT l.key,l.label,l.position,COUNT(f.unique_customer_id)::int AS customers,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_bills) END::int AS bills,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_gross) END AS gross,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_return) END AS returns,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND (SELECT complete FROM financial_source_coverage)
                THEN 0 ELSE SUM(f.period_net) END AS net,
           CASE WHEN COUNT(f.unique_customer_id)=0 THEN (SELECT complete FROM financial_source_coverage)
                ELSE BOOL_AND(f.financial_coverage) END AS financial_coverage_complete
      FROM buyer_labels l LEFT JOIN filtered f ON f.buyer_segment=l.key
     GROUP BY l.key,l.label,l.position
),
showroom_contribution AS (
    SELECT r.id AS branch_id,r.code AS branch_code,r.name AS branch_name,
           to_char(r.active_since,'YYYY-MM-DD') AS active_since,
           CASE WHEN r.active_since IS NULL THEN 'not_trading'
                WHEN r.active_since > $2::date THEN 'not_yet_open'
                WHEN fc.complete AND k.coverage_state='covered' THEN 'covered'
                WHEN fc.has_evidence OR COUNT(f.unique_customer_id)>0 OR k.coverage_state='covered' THEN 'partial'
                ELSE 'missing' END AS coverage_state,
           COUNT(f.unique_customer_id)::int AS customers,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND fc.complete THEN 0
                WHEN COUNT(*) FILTER (WHERE f.financial_values_available)>0
                THEN COUNT(*) FILTER (WHERE f.period_bills>0)::int ELSE NULL END AS buyers,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND fc.complete THEN 0 ELSE SUM(f.period_bills) END::int AS bills,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND fc.complete THEN 0 ELSE SUM(f.period_gross) END AS gross,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND fc.complete THEN 0 ELSE SUM(f.period_return) END AS returns,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND fc.complete THEN 0 ELSE SUM(f.period_net) END AS net,
           COUNT(*) FILTER (WHERE f.registration_segment='new_registration')::int AS new_registrations,
           COUNT(*) FILTER (WHERE f.registration_segment='existing_registration')::int AS existing_registrations,
           COUNT(*) FILTER (WHERE f.registration_segment='registration_unknown')::int AS unknown_registrations,
           COUNT(*) FILTER (WHERE f.buyer_segment='first_time_buyer')::int AS first_time_buyers,
           COUNT(*) FILTER (WHERE f.buyer_segment='existing_buyer')::int AS existing_buyers,
           COUNT(*) FILTER (WHERE f.buyer_segment='unknown_purchase')::int AS unknown_purchase,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND k.coverage_state='covered' THEN 0
                ELSE SUM(f.new_kitty_accounts) END::int AS new_kitty_accounts,
           CASE WHEN COUNT(f.unique_customer_id)=0 AND k.coverage_state='covered' THEN 0
                ELSE SUM(f.active_kitty_accounts) END::int AS active_kitty_accounts,
           fc.complete AS financial_coverage_complete,
           (k.coverage_state='covered') IS TRUE AS kitty_coverage_complete
      FROM roster r JOIN financial_branch_coverage fc ON fc.id=r.id
      LEFT JOIN filtered f ON f.branch_id=r.id
      LEFT JOIN kitty.scheme_calling_branch_sync k ON k.branch_id=r.id
     WHERE $4::int[] IS NULL OR r.id=ANY($4)
     GROUP BY r.id,r.code,r.name,r.active_since,fc.complete,fc.has_evidence,k.coverage_state
),
rso_contribution AS (
    SELECT f.rso_emp_code,CASE WHEN f.rso_emp_code IS NULL THEN 'Unassigned'
           ELSE COALESCE(MAX(f.rso_name),'RSO') END AS rso_name,
           COUNT(*)::int AS customers,
           CASE WHEN COUNT(*) FILTER (WHERE financial_values_available)>0
                THEN COUNT(*) FILTER (WHERE period_bills>0)::int ELSE NULL END AS buyers,
           SUM(period_bills)::int AS bills,SUM(period_gross) AS gross,
           SUM(period_return) AS returns,SUM(period_net) AS net,
           COUNT(*) FILTER (WHERE registration_segment='new_registration')::int AS new_registrations,
           COUNT(*) FILTER (WHERE registration_segment='existing_registration')::int AS existing_registrations,
           COUNT(*) FILTER (WHERE registration_segment='registration_unknown')::int AS unknown_registrations,
           COUNT(*) FILTER (WHERE buyer_segment='first_time_buyer')::int AS first_time_buyers,
           COUNT(*) FILTER (WHERE buyer_segment='existing_buyer')::int AS existing_buyers,
           COUNT(*) FILTER (WHERE buyer_segment='unknown_purchase')::int AS unknown_purchase,
           SUM(new_kitty_accounts)::int AS new_kitty_accounts,
           SUM(active_kitty_accounts)::int AS active_kitty_accounts,
           BOOL_AND(financial_coverage) AS financial_coverage_complete,
           BOOL_AND(kitty_coverage) AS kitty_coverage_complete
      FROM filtered f GROUP BY f.rso_emp_code
),
month_windows AS (
    SELECT to_char(m.month_start,'YYYY-MM') AS month,
           GREATEST($1::date,m.month_start::date) AS period_from,
           LEAST($2::date,(m.month_start+INTERVAL '1 month'-INTERVAL '1 day')::date) AS period_to
      FROM generate_series(date_trunc('month',$1::date),date_trunc('month',$2::date),INTERVAL '1 month') m(month_start)
),
month_branch_coverage AS (
    SELECT m.month,r.id,
           (r.active_since IS NOT NULL AND r.active_since<=m.period_to) AS eligible,
           (r.active_since IS NOT NULL AND r.active_since<=m.period_to
            AND p.days>=m.period_to-GREATEST(m.period_from,r.active_since)+1
            AND s.days>=m.period_to-GREATEST(m.period_from,r.active_since)+1) AS complete
      FROM month_windows m CROSS JOIN roster r
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS days FROM payments.branch_day_sync
          WHERE branch_code=r.code
            AND invoice_date BETWEEN GREATEST(m.period_from,r.active_since) AND m.period_to) p ON TRUE
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS days FROM sales.branch_day_sync
          WHERE branch_code=r.code
            AND sale_date BETWEEN GREATEST(m.period_from,r.active_since) AND m.period_to) s ON TRUE
     WHERE $4::int[] IS NULL OR r.id=ANY($4)
),
month_coverage AS (
    SELECT month,COUNT(*) FILTER (WHERE eligible)>0
           AND COALESCE(BOOL_AND(complete) FILTER (WHERE eligible),FALSE) AS complete
      FROM month_branch_coverage GROUP BY month
),
month_bills AS (
    SELECT to_char(b.bill_first_date,'YYYY-MM') AS month,COUNT(*)::int AS records,
           COUNT(DISTINCT b.unique_customer_id) FILTER (WHERE b.gross_invoice_amt>0)::int AS buyers,
           COUNT(DISTINCT b.unique_bill_id) FILTER (WHERE b.gross_invoice_amt>0)::int AS bills,
           SUM(b.gross_invoice_amt) AS gross,SUM(b.sales_return_value) AS returns,
           SUM(b.gross_invoice_amt-b.sales_return_value) AS net
      FROM bill_facts b JOIN filtered f ON f.unique_customer_id=b.unique_customer_id
     WHERE b.bill_first_date BETWEEN $1::date AND $2::date
     GROUP BY to_char(b.bill_first_date,'YYYY-MM')
),
month_accounts AS (
    SELECT to_char(a.enrollment_date,'YYYY-MM') AS month,COUNT(*)::int AS accounts
      FROM account_facts a JOIN filtered f ON f.branch_id=a._branch_id AND f.customer_id=a.customer_id
     WHERE a.enrollment_date BETWEEN $1::date AND $2::date AND f.kitty_coverage
     GROUP BY to_char(a.enrollment_date,'YYYY-MM')
),
monthly_trend AS (
    SELECT m.month,to_char(m.period_from,'YYYY-MM-DD') AS "from",to_char(m.period_to,'YYYY-MM-DD') AS "to",
           CASE WHEN b.records>0 OR c.complete THEN COALESCE(b.buyers,0) ELSE NULL END AS buyers,
           CASE WHEN b.records>0 OR c.complete THEN COALESCE(b.bills,0) ELSE NULL END AS bills,
           CASE WHEN b.records>0 OR c.complete THEN COALESCE(b.gross,0) ELSE NULL END AS gross,
           CASE WHEN b.records>0 OR c.complete THEN COALESCE(b.returns,0) ELSE NULL END AS returns,
           CASE WHEN b.records>0 OR c.complete THEN COALESCE(b.net,0) ELSE NULL END AS net,
           a.accounts AS new_kitty_accounts,COALESCE(c.complete,FALSE) AS financial_coverage_complete,
           'retained_snapshot'::text AS kitty_enrollment_basis
      FROM month_windows m LEFT JOIN month_coverage c ON c.month=m.month
      LEFT JOIN month_bills b ON b.month=m.month LEFT JOIN month_accounts a ON a.month=m.month
),
page_rows AS (
    SELECT f.* FROM filtered f
     ORDER BY period_net DESC NULLS LAST,last_purchase DESC NULLS LAST,
              customer_name ASC NULLS LAST,unique_customer_id
     LIMIT ${PAGINATION_PAGE_SIZE} OFFSET (SELECT (page-1)*${PAGINATION_PAGE_SIZE} FROM page_meta)
)
SELECT (SELECT row_to_json(t) FROM totals t) AS summary,
       (SELECT json_agg(r ORDER BY position) FROM registration_totals r) AS registration_segments,
       (SELECT json_agg(b ORDER BY position) FROM buyer_totals b) AS buyer_segments,
       COALESCE((SELECT json_agg(p ORDER BY period_net DESC NULLS LAST,last_purchase DESC NULLS LAST,
                    customer_name ASC NULLS LAST,unique_customer_id) FROM page_rows p),'[]'::json) AS customers,
       (SELECT row_to_json(pm) FROM page_meta pm) AS pagination,
       COALESCE((SELECT json_agg(s ORDER BY s.branch_code,s.branch_id) FROM showroom_contribution s),'[]'::json) AS showroom_contribution,
       COALESCE((SELECT json_agg(r ORDER BY r.net DESC NULLS LAST,r.rso_name,r.rso_emp_code) FROM rso_contribution r),'[]'::json) AS rso_contribution,
       COALESCE((SELECT json_agg(m ORDER BY m.month) FROM monthly_trend m),'[]'::json) AS monthly_trend,
       (SELECT to_char(MIN(first_purchase),'YYYY-MM-DD') FROM customer_facts
         WHERE $4::int[] IS NULL OR branch_id=ANY($4)) AS history_from,
       COALESCE((SELECT json_agg(o ORDER BY o.label,o.value) FROM (
           SELECT COALESCE(rso_emp_code::text,'unassigned') AS value,
                  CASE WHEN rso_emp_code IS NULL THEN 'Unassigned'
                       ELSE COALESCE(MAX(rso_name),'RSO') || ' · ' || rso_emp_code::text END AS label
             FROM customer_facts WHERE $4::int[] IS NULL OR branch_id=ANY($4) GROUP BY rso_emp_code
       ) o),'[]'::json) AS rso_options`;

const COVERAGE_SQL = `
/* customer-mis: roster coverage, independent of search/result presence */
SELECT r.id,r.code,r.name,to_char(r.active_since,'YYYY-MM-DD') AS active_since,
       CASE WHEN r.active_since IS NULL OR r.active_since > $2::date THEN 0
            ELSE $2::date-GREATEST($1::date,r.active_since)+1 END AS expected_days,
       c.covered_days AS crm_days,c.last_sync_at AS crm_synced_at,
       p.covered_days AS payments_days,p.last_sync_at AS payments_synced_at,
       s.covered_days AS sales_days,s.last_sync_at AS sales_synced_at,
       k.coverage_state AS kitty_state,k.last_sync_at AS kitty_synced_at
  FROM core.v_active_branches r
  LEFT JOIN LATERAL (SELECT COUNT(*)::int AS covered_days,MAX(last_sync_at) AS last_sync_at
      FROM crm.branch_day_sync WHERE branch_id=r.id
       AND created_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date) c ON TRUE
  LEFT JOIN LATERAL (SELECT COUNT(*)::int AS covered_days,MAX(last_sync_at) AS last_sync_at
      FROM payments.branch_day_sync WHERE branch_code=r.code
       AND invoice_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date) p ON TRUE
  LEFT JOIN LATERAL (SELECT COUNT(*)::int AS covered_days,MAX(last_sync_at) AS last_sync_at
      FROM sales.branch_day_sync WHERE branch_code=r.code
       AND sale_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date) s ON TRUE
  LEFT JOIN kitty.scheme_calling_branch_sync k ON k.branch_id=r.id
 WHERE r.is_active=TRUE ORDER BY r.code,r.id`;

export const coverageFromRows = (rows, filters) => {
    const branches = rows.map((row) => {
        const expectedDays = Number(row.expected_days) || 0;
        const sources = Object.fromEntries(['crm', 'payments', 'sales'].map((source) => [source, {
            covered_days: Number(row[`${source}_days`]) || 0,
            expected_days: expectedDays,
            last_sync_at: row[`${source}_synced_at`] || null,
        }]));
        sources.kitty = { coverage_state: row.kitty_state || 'missing', last_sync_at: row.kitty_synced_at || null };
        const complete = expectedDays > 0
            && ['crm', 'payments', 'sales'].every((source) => sources[source].covered_days >= expectedDays)
            && row.kitty_state === 'covered';
        const hasData = ['crm', 'payments', 'sales'].some((source) => sources[source].covered_days > 0)
            || row.kitty_state === 'covered';
        const coverageState = !row.active_since ? 'not_trading'
            : row.active_since > filters.to ? 'not_yet_open'
                : complete ? 'covered' : hasData ? 'partial' : 'missing';
        return {
            id: Number(row.id), code: row.code, name: row.name,
            active_since: row.active_since || null,
            coverage: complete, coverage_state: coverageState, sources,
        };
    });
    const selectedIds = filters.branchIds ?? (filters.branchId ? [filters.branchId] : null);
    const selected = branches.filter((branch) => !selectedIds || selectedIds.includes(branch.id));
    const eligible = selected.filter((branch) => branch.active_since && branch.active_since <= filters.to);
    const missing = eligible.filter((branch) => !branch.coverage);
    return {
        branches,
        coverage: {
            complete: missing.length === 0,
            eligibleShowrooms: eligible.length,
            coveredShowrooms: eligible.length - missing.length,
            missingShowrooms: missing.map(({ id, code, coverage_state }) => ({ id, code, coverage_state })),
            selectedBranchAvailable: !selectedIds || selected.length === selectedIds.length,
            basis: 'Day-sync evidence for the selected period; active kitty is the latest source snapshot. Missing evidence is not zero business.',
        },
    };
};

export const customerMis = async ({ user, ...params } = {}) => {
    // Preserve the current CEO analytics policy even when called outside a route.
    if (user?.role !== 'super_admin') invalid('Customer MIS is available to the CEO only.', 403);
    const filters = parseMisFilters(params);
    const [facts, coverageRows] = await Promise.all([
        pool.query(MIS_SQL, [...misFilterParams(filters), filters.page]),
        pool.query(COVERAGE_SQL, [filters.from, filters.to]),
    ]);
    const data = facts.rows[0];
    if (!data) throw new Error('Customer MIS query returned no summary.');
    const { branches, coverage } = coverageFromRows(coverageRows.rows, filters);
    if (!coverage.selectedBranchAvailable) invalid('Selected showroom is not in the active branch roster.');
    return {
        period: { from: filters.from, to: filters.to },
        summary: data.summary,
        registration_segments: data.registration_segments,
        buyer_segments: data.buyer_segments,
        customers: data.customers,
        showroom_contribution: data.showroom_contribution || [],
        rso_contribution: data.rso_contribution || [],
        monthly_trend: data.monthly_trend || [],
        pagination: { ...data.pagination, perPage: PAGINATION_PAGE_SIZE },
        branches, coverage, rso_options: data.rso_options,
        definitions: {
            purchase_basis: 'Bills use their first bill date in the selected period. Bill count includes positive-gross purchase bills; returns remain visible separately.',
            registration_basis: 'New registration means registered in this period; existing means registered earlier. Missing dates or purchases before registration are classified separately.',
            directory_basis: 'Customers in both segment tables counts every matching customer record, including records with no purchase in the selected period. Bills and sales amounts cover only that period.',
            buyer_basis: 'Positive observed bills distinguish first-time and existing buyers in available history. No purchase requires complete payment and sales evidence for this period; otherwise absent purchases are classified as purchase evidence incomplete.',
            financial_basis: 'Amounts and bill counts are observed subtotals when financial_coverage_complete is false. Missing period records produce unknown values unless both payment and sales day coverage prove zero. Source gaps are excluded from no-purchase classification.',
            kitty_basis: `New accounts use enrollment date. Active accounts are the current source snapshot as of ${filters.today}. Missing branch snapshot coverage produces unknown account counts; summary counts are known-source subtotals when kitty_coverage_complete is false.`,
            coverage_basis: coverage.basis,
            identity_basis: 'Each showroom/customer ID remains separate. Missing customer masters remain visible when bill or account evidence provides the identity.',
            returns_basis: 'Net is gross invoice amount minus positive sales-return value, attributed to the original bill date. It is not a return-transaction-date report.',
            history_from: data.history_from || null,
            history_limitation: 'First purchase means first observed in retained history. Earlier purchases and incomplete source days cannot be ruled out.',
            collection_limitation: 'Kitty receipt amounts are unavailable here; installment counts and RSO aggregate collections are not customer receipt totals.',
            contribution_basis: 'Showroom and RSO contributions use this same filtered customer cohort. RSO means the customer owner, not the representative credited on each bill. Unassigned owners remain a separate group.',
            monthly_basis: 'Monthly activity uses the same selected customer cohort and original bill dates. Month boundaries are clipped to the selected dates. Monthly unique buyers can repeat across months; their sum is not the period unique buyer count. Missing source months stay unknown.',
            monthly_kitty_basis: 'Monthly new kitty accounts are observed enrollments in the retained customer-account snapshot. Empty historical months remain unknown because a current snapshot cannot prove historical completeness.',
        },
    };
};

// CSV is a full-cohort export. Operational page size and page offset never
// enter this query; the cursor bounds application memory, not exported rows.
const EXPORT_SQL = `${MIS_FACTS_SQL}
SELECT f.unique_customer_id,f.branch_code,f.customer_id,f.customer_name,f.mobile,
       f.rso_emp_code,f.rso_name,to_char(f.created_date,'YYYY-MM-DD') AS created_date,
       f.registration_segment,f.buyer_segment,
       to_char(f.first_purchase,'YYYY-MM-DD') AS first_purchase,
       to_char(f.last_purchase,'YYYY-MM-DD') AS last_purchase,
       f.lifetime_bills,f.period_bills,f.period_gross,f.period_return,f.period_net,
       f.new_kitty_accounts,f.active_kitty_accounts,
       f.financial_coverage,f.financial_values_available,f.kitty_coverage,f.missing_customer_master,
       CASE WHEN f.financial_coverage THEN 'verified_period'
            WHEN f.financial_values_available THEN 'observed_subtotal' ELSE 'unknown' END AS financial_basis
  FROM filtered f
 ORDER BY f.period_net DESC NULLS LAST,f.last_purchase DESC NULLS LAST,
          f.customer_name ASC NULLS LAST,f.unique_customer_id`;

export const CUSTOMER_MIS_EXPORT_COLUMNS = [
    ['period_from', 'Period from'], ['period_to', 'Period to'],
    ['filter_branch_id', 'Showroom filter'], ['filter_rso', 'Customer-owner RSO filter'],
    ['filter_query', 'Search filter'], ['filter_segment', 'Segment filter'],
    ['filter_customer_id', 'Customer ID filter'], ['filter_customer_name', 'Customer name filter'],
    ['filter_mobile', 'Mobile filter'], ['filter_bill_no', 'Bill number filter'],
    ['filter_kitty_account_no', 'Kitty account filter'],
    ['branch_code', 'Showroom'], ['customer_id', 'Customer ID'],
    ['customer_name', 'Customer name'], ['mobile', 'Mobile'],
    ['rso_emp_code', 'Owner RSO code'], ['rso_name', 'Owner RSO name'],
    ['created_date', 'Registration date'], ['registration_segment', 'Registration segment'],
    ['buyer_segment', 'Purchase segment'], ['first_purchase', 'First observed purchase'],
    ['last_purchase', 'Last observed purchase'], ['lifetime_bills', 'Observed lifetime bills', 'number'],
    ['period_bills', 'Period bills', 'number'], ['period_gross', 'Period gross INR', 'number'],
    ['period_return', 'Period returns INR', 'number'], ['period_net', 'Period net INR', 'number'],
    ['new_kitty_accounts', 'New kitty accounts', 'number'], ['active_kitty_accounts', 'Current active kitty accounts', 'number'],
    ['financial_basis', 'Financial amount basis'], ['financial_coverage', 'Financial coverage complete'],
    ['financial_values_available', 'Financial values available'], ['kitty_coverage', 'Current kitty coverage complete'],
    ['missing_customer_master', 'Customer master missing'], ['history_basis', 'History basis'],
].map(([key, header, type]) => ({ key, header, ...(type ? { type } : {}) }));

/* The aggregate reports are bounded — one row per showroom, per RSO, per month
   — so they are exported straight from the same read the screen uses, with no
   cursor. A showroom with no data still exports its row, carrying its coverage
   state, so "no data" and "zero business" stay distinguishable in the file. */
const AGGREGATE_VIEWS = {
    showrooms: {
        key: 'showroom_contribution',
        filename: 'showroom-contribution',
        columns: [
            ['branch_code', 'Showroom'], ['branch_name', 'Showroom name'],
            ['active_since', 'Trading since'], ['coverage_state', 'Coverage state'],
            ['customers', 'Customers', 'number'], ['buyers', 'Buying customers', 'number'],
            ['bills', 'Bills', 'number'], ['gross', 'Gross INR', 'number'],
            ['returns', 'Returns INR', 'number'], ['net', 'Net INR', 'number'],
            ['new_registrations', 'New registrations', 'number'],
            ['existing_registrations', 'Existing registrations', 'number'],
            ['unknown_registrations', 'Unknown registrations', 'number'],
            ['first_time_buyers', 'First-time buyers', 'number'],
            ['existing_buyers', 'Existing buyers', 'number'],
            ['unknown_purchase', 'Unknown purchase coverage', 'number'],
            ['new_kitty_accounts', 'New kitty accounts', 'number'],
            ['active_kitty_accounts', 'Active kitty accounts', 'number'],
            ['financial_coverage_complete', 'Financial coverage complete'],
            ['kitty_coverage_complete', 'Kitty coverage complete'],
        ],
    },
    rsos: {
        key: 'rso_contribution',
        filename: 'rso-contribution',
        columns: [
            ['rso_emp_code', 'RSO code'], ['rso_name', 'RSO name'],
            ['customers', 'Customers', 'number'], ['buyers', 'Buying customers', 'number'],
            ['bills', 'Bills', 'number'], ['gross', 'Gross INR', 'number'],
            ['returns', 'Returns INR', 'number'], ['net', 'Net INR', 'number'],
            ['new_registrations', 'New registrations', 'number'],
            ['existing_registrations', 'Existing registrations', 'number'],
            ['unknown_registrations', 'Unknown registrations', 'number'],
            ['first_time_buyers', 'First-time buyers', 'number'],
            ['existing_buyers', 'Existing buyers', 'number'],
            ['unknown_purchase', 'Unknown purchase coverage', 'number'],
            ['new_kitty_accounts', 'New kitty accounts', 'number'],
            ['active_kitty_accounts', 'Active kitty accounts', 'number'],
            ['financial_coverage_complete', 'Financial coverage complete'],
            ['kitty_coverage_complete', 'Kitty coverage complete'],
        ],
    },
    monthly: {
        key: 'monthly_trend',
        filename: 'monthly-trend',
        columns: [
            ['month', 'Month'], ['from', 'Window from'], ['to', 'Window to'],
            ['buyers', 'Unique buyers in month', 'number'], ['bills', 'Bills', 'number'],
            ['gross', 'Gross INR', 'number'], ['returns', 'Returns INR', 'number'],
            ['net', 'Net INR', 'number'],
            ['new_kitty_accounts', 'New kitty accounts', 'number'],
            ['financial_coverage_complete', 'Financial coverage complete'],
            ['kitty_enrollment_basis', 'Kitty enrolment basis'],
        ],
    },
};

export const CUSTOMER_MIS_EXPORT_VIEWS = Object.freeze(['customers', ...Object.keys(AGGREGATE_VIEWS)]);

/**
 * One aggregate report as CSV rows, under the SAME filters as the screen.
 * Monthly unique buyers are per-month figures and are never summed into a
 * period total — the file repeats that in its basis column.
 */
export const customerMisViewExport = async ({ user, view, ...params } = {}) => {
    if (user?.role !== 'super_admin') invalid('Customer MIS is available to the CEO only.', 403);
    const definition = AGGREGATE_VIEWS[view];
    if (!definition) invalid('Unknown export view.');
    const report = await customerMis({ user, ...params });
    const filters = parseMisFilters(params);
    const metadata = {
        period_from: filters.from, period_to: filters.to,
        filter_branch_id: filters.branchIds?.join(',') || null,
        filter_rso: filters.rso?.join(',') || null,
        filter_query: String(params.q || '').trim().slice(0, 100),
        filter_segment: filters.segment || 'all',
        filter_customer_id: String(params.customerId || '').trim().slice(0, 64) || null,
        filter_customer_name: String(params.customerName || '').trim().slice(0, 100) || null,
        filter_mobile: String(params.mobile || '').trim().slice(0, 32) || null,
        filter_bill_no: String(params.billNo || '').trim().slice(0, 64) || null,
        filter_kitty_account_no: String(params.kittyAccountNo || '').trim().slice(0, 64) || null,
        history_basis: view === 'monthly'
            ? 'Each month is counted on its own window. Monthly unique buyers must not be summed into a period total — one customer buying in two months is one buyer, not two.'
            : 'Available retained history; returns use original bill date; active kitty is the current snapshot.',
    };
    const columns = [
        ...CUSTOMER_MIS_EXPORT_COLUMNS.filter((column) => column.key.startsWith('filter_')
            || column.key.startsWith('period_')),
        ...definition.columns.map(([key, header, type]) => ({ key, header, ...(type ? { type } : {}) })),
        { key: 'history_basis', header: 'History basis' },
    ];
    const rows = (report[definition.key] || []).map((row) => ({ ...row, ...metadata }));
    return {
        filename: `customer-mis-${definition.filename}-${filters.from}-to-${filters.to}.csv`,
        columns, rows, metadata,
    };
};

export const openCustomerMisExport = async ({ user, ...params } = {}) => {
    if (user?.role !== 'super_admin') invalid('Customer MIS is available to the CEO only.', 403);
    const filters = parseMisFilters({ ...params, page: 1 });
    const client = await pool.connect();
    let closed = false;
    const cancel = () => {
        if (closed) return;
        closed = true;
        // Destroy the dedicated connection on disconnect, including a FETCH in
        // flight. It must never re-enter the shared pool with an open cursor.
        client.release(true);
    };
    const close = async () => {
        if (closed) return;
        closed = true;
        let destroy = false;
        try { await client.query('ROLLBACK'); } catch { destroy = true; }
        client.release(destroy);
    };
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='30000ms'");
        await client.query("SET LOCAL idle_in_transaction_session_timeout='60000ms'");
        const roster = await client.query(`SELECT id FROM core.v_active_branches
            WHERE is_active=TRUE AND ($1::int[] IS NULL OR id=ANY($1))`, [filters.branchIds]);
        if (filters.branchIds && roster.rows.length !== filters.branchIds.length) {
            invalid('Selected showroom is not in the active branch roster.');
        }
        // Identical bindings to the on-screen reader: the export is the same
        // filtered set, not a differently-filtered second query.
        await client.query(`DECLARE customer_mis_export_cursor NO SCROLL CURSOR FOR ${EXPORT_SQL}`,
            misFilterParams(filters));
        return {
            filename: `customer-mis-${filters.from}-to-${filters.to}.csv`,
            columns: CUSTOMER_MIS_EXPORT_COLUMNS,
            metadata: {
                period_from: filters.from, period_to: filters.to,
                filter_branch_id: filters.branchIds?.join(',') || null,
                filter_rso: filters.rso?.join(',') || null,
                filter_query: String(params.q || '').trim().slice(0, 100),
                filter_segment: filters.segment || 'all',
                /* The narrowing filters are stamped on every exported row so a
                   saved file still says which slice of customers it is. */
                filter_customer_id: String(params.customerId || '').trim().slice(0, 64) || null,
                filter_customer_name: String(params.customerName || '').trim().slice(0, 100) || null,
                filter_mobile: String(params.mobile || '').trim().slice(0, 32) || null,
                filter_bill_no: String(params.billNo || '').trim().slice(0, 64) || null,
                filter_kitty_account_no: String(params.kittyAccountNo || '').trim().slice(0, 64) || null,
                history_basis: 'Available retained history; returns use original bill date; active kitty is the current snapshot.',
            },
            readBatch: async () => {
                if (closed) return [];
                const result = await client.query('FETCH FORWARD 1000 FROM customer_mis_export_cursor');
                return result.rows;
            },
            close, cancel,
        };
    } catch (error) {
        await close();
        throw error;
    }
};
