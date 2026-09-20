/* ───────────────────────────────────────────────────────────────────────
   Customer purchase history — ONE observed-qualifying purchase definition.

   The Customer MIS (crmCustomerMis.service.js), the customer directory
   (crmCustomer.service.js) and the Customer 360 profile
   (crmInsights.service.js) compose their SQL from the fragments in this
   file, so a bill that qualifies on one screen qualifies on every screen.
   Contract: docs/implementation/customer-mis-contract.md.

   Bill identity. One bill is FY/showroom/invoice (unique_bill_id). Its
   customer comes from the payment documents seen through the as-of date:
   exactly one distinct non-blank customer key links it; two or more make it
   ambiguous and it counts for nobody; none leaves it unlinked. The same rule
   backs payments.v_bill_net.linked_unique_customer_id.

   Qualifying (observed) bill: at least one positive-quantity, positive-priced
   sale line; no missing-price, zero-quantity or non-positive positive-sale
   line; and gross sale value less the absolute value of its return lines
   through the as-of date above zero. Purchase date is the earliest positive
   sale date. The source has no posted/void status, so this is an OBSERVED
   purchase, not a verified finalized sale.

   Money stays PostgreSQL NUMERIC and reaches the API as strings.

   Also here (W3-05): the selected-period summary (MIS period semantics),
   classifyInactivity with its SQL twin inactivityBucketSql, and the
   history-start / coverage inputs that decide "never purchased" versus
   "history unknown". The Customer MIS takes its calendar-month rule
   (calendarMonthsBefore) and its no-purchase split (inactivityBucketSql)
   from here too (W10-03), so the MIS, the directory and the profile cannot
   disagree on a boundary day.

   New customers (owner decision OQ-14, 14-Sep-2026): there is NO
   history-length rule. A customer is "new" in a period when their first
   qualifying purchase in ALL available data falls inside it. That is always
   labelled "new within available history" with the history start date
   shown — never a confirmed first-ever purchase, and never new to the
   business, because showroom customer IDs are not merged across showrooms.
   Only real sale bills count (bill count, last purchase, new and inactive
   status); payment-only advance or booking documents are payments, never
   bills.

   Manual links (W10-02, U202). With `linkOverrides: true` the builders below
   apply crm.v_customer_link_current AFTER the source link, the rule of
   crmLinkOverrides.service.js: a bill with any override event no longer
   uses its source link (sourceLinkAppliesSql), a current 'link' counts it
   for the chosen customer of the bill's own showroom (link_state 'manual'),
   and an 'unlink' counts it for nobody (link_state 'unlinked',
   link_override 'unlink'). The override set is read as one join on the
   current-state view, never as a per-bill subquery. Readers treat
   link_state IN ('direct','manual') as linked. Callers pass the flag from
   crmLinkOverrides.withLinkOverrides, so a database without the migration
   reads source links only. Without the flag (the default, which the
   thank-you generator and reception visits use) the SQL is unchanged.
   ─────────────────────────────────────────────────────────────────── */
import { pool } from '../config/db.js';

export const CUSTOMER_KEY_MAX_LENGTH = 250;
const CUSTOMER_KEY_RE = /^[1-9]\d*\/.+/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLACEHOLDER_RE = /^\$[1-9]\d*$/;

/** Label for every figure computed from this definition. */
export const PURCHASE_HISTORY_BASIS = 'observed_qualifying_mis_definition';
/** How "new" is decided (OQ-14): no history-length rule, all available data. */
export const NEW_CUSTOMER_BASIS = 'first_qualifying_purchase_in_all_available_history';

/** A canonical customer key: "<branch_id>/<customer code>", at most 250 chars. */
export const isCustomerKey = (value) => typeof value === 'string'
    && value.length <= CUSTOMER_KEY_MAX_LENGTH
    && CUSTOMER_KEY_RE.test(value);

export const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const placeholder = (value, name) => {
    if (!PLACEHOLDER_RE.test(String(value))) throw new Error(`${name} must be a SQL parameter placeholder such as $1.`);
    return value;
};

/* One bill reduced from its sale lines. Prices are already line values:
   signed quantity is never multiplied by signed price, and return lines
   count by absolute value whatever sign the source gave their price. */
export const SOURCE_BILL_AGGREGATES = `MIN(s.invno) AS invoice_no,
            MIN(s.sale_date) FILTER (WHERE s.qty>0 AND s.finalsalepricewithtax>0) AS purchase_date,
            MAX(s.sale_date) AS last_movement,
            SUM(CASE WHEN s.qty>0 THEN s.finalsalepricewithtax ELSE 0 END)::numeric AS gross_amount,
            SUM(CASE WHEN s.qty<0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END)::numeric AS return_amount,
            COUNT(*) FILTER (WHERE s.finalsalepricewithtax IS NULL OR s.qty=0
                OR (s.qty>0 AND s.finalsalepricewithtax<=0)) AS invalid_lines`;

/* Customer identity of one bill from its payment documents. */
export const BILL_IDENTITY_AGGREGATES = `COUNT(DISTINCT p.unique_customer_id) FILTER (WHERE NULLIF(TRIM(p.customer_id),'') IS NOT NULL) AS identity_count,
            MIN(p.unique_customer_id) FILTER (WHERE NULLIF(TRIM(p.customer_id),'') IS NOT NULL) AS candidate_key`;

export const QUALIFYING_BILL_PREDICATE = 'purchase_date IS NOT NULL AND invalid_lines=0 AND net_amount>0';

/** Link states a reader counts as linked to unique_customer_id. */
export const LINKED_BILL_STATES_SQL = "('direct','manual')";

/* Requires source_bills and customer_links CTEs above it (the columns of
   SOURCE_BILL_AGGREGATES plus unique_bill_id and branch_id, and the columns of
   BILL_IDENTITY_AGGREGATES keyed by unique_bill_id). Exported so a caller
   with its own bill window (the thank-you generator) can share the exact link
   and qualification text instead of carrying a copy.

   linkOverrides true (U202) adds two columns: source_link_state (the state
   the payment documents alone give) and link_override ('link', 'unlink' or
   NULL, the bill's current override). */
export const observedAndQualifiedCtes = ({ linkOverrides = false } = {}) => (linkOverrides ? `observed_bills AS (
        SELECT s.*,s.gross_amount-s.return_amount AS net_amount,
            CASE WHEN o.entity_key IS NOT NULL THEN mc.unique_customer_id ELSE c.unique_customer_id END AS unique_customer_id,
            CASE WHEN o.entity_key IS NOT NULL THEN CASE WHEN mc.id IS NOT NULL THEN 'manual' ELSE 'unlinked' END
                WHEN l.identity_count>1 THEN 'ambiguous' WHEN c.id IS NULL THEN 'unlinked' ELSE 'direct' END AS link_state,
            CASE WHEN l.identity_count>1 THEN 'ambiguous' WHEN c.id IS NULL THEN 'unlinked' ELSE 'direct' END AS source_link_state,
            o.action AS link_override
        FROM source_bills s LEFT JOIN customer_links l ON l.unique_bill_id=s.unique_bill_id
        LEFT JOIN crm.customers c ON l.identity_count=1 AND c.unique_customer_id=l.candidate_key AND c.branch_id=s.branch_id
        -- One row per bill with any override event (crmLinkOverrides sourceLinkAppliesSql): its source link no longer applies.
        LEFT JOIN crm.v_customer_link_current o ON o.entity_type='bill' AND o.entity_key=s.unique_bill_id
        -- A current manual link counts for a customer of the bill's own showroom only (OQ-05).
        LEFT JOIN crm.customers mc ON o.action='link' AND mc.id=o.customer_id AND mc.branch_id=s.branch_id
    ), qualified_bills AS (
        SELECT * FROM observed_bills WHERE ${QUALIFYING_BILL_PREDICATE}
    )` : `observed_bills AS (
        SELECT s.*,s.gross_amount-s.return_amount AS net_amount,c.unique_customer_id,
            CASE WHEN l.identity_count>1 THEN 'ambiguous' WHEN c.id IS NULL THEN 'unlinked' ELSE 'direct' END AS link_state
        FROM source_bills s LEFT JOIN customer_links l ON l.unique_bill_id=s.unique_bill_id
        LEFT JOIN crm.customers c ON l.identity_count=1 AND c.unique_customer_id=l.candidate_key AND c.branch_id=s.branch_id
    ), qualified_bills AS (
        SELECT * FROM observed_bills WHERE ${QUALIFYING_BILL_PREDICATE}
    )`);

/**
 * Roster-wide CTEs (Customer MIS): every bill of the roster's showrooms from
 * each showroom's active_since through the as-of date, linked or not.
 * Produces source_bills, customer_links, observed_bills, qualified_bills.
 * The roster CTE must expose id and active_since.
 *
 * The payment documents of each bill are reached by the base columns
 * (_branch_id, invoice_no, bill_fy_year) that the computed unique_bill_id is
 * built from, with the computed key kept as an exact check. Joining on the
 * computed key alone gave PostgreSQL no usable estimate (W4-05 measured
 * 13.1 s for this CTE on a 50k-customer fixture).
 */
export const purchaseHistoryCtesForRoster = ({ rosterCte = 'roster', asOfParam, linkOverrides = false }) => {
    const asOf = placeholder(asOfParam, 'asOfParam');
    if (!/^[a-z_][a-z0-9_]*$/.test(rosterCte)) throw new Error('rosterCte must be a CTE name.');
    return `source_bills AS (
        SELECT s.unique_bill_id,s._branch_id AS branch_id,MIN(s.bill_fy_year) AS bill_fy_year,${SOURCE_BILL_AGGREGATES}
        FROM sales.v_transactions s JOIN ${rosterCte} r ON r.id=s._branch_id
        WHERE r.active_since IS NOT NULL AND s.sale_date>=r.active_since AND s.sale_date<=${asOf}::date
            AND NULLIF(TRIM(s.invno),'') IS NOT NULL
        GROUP BY s.unique_bill_id,s._branch_id
    ), customer_links AS (
        SELECT p.unique_bill_id,${BILL_IDENTITY_AGGREGATES}
        FROM source_bills s
        JOIN payments.v_collections p ON p._branch_id=s.branch_id AND p.invoice_no=s.invoice_no
            AND p.bill_fy_year=s.bill_fy_year AND p.unique_bill_id=s.unique_bill_id
        WHERE p.invoice_date<=${asOf}::date GROUP BY p.unique_bill_id
    ), ${observedAndQualifiedCtes({ linkOverrides })}`;
};

/**
 * Customer-keyed CTEs (directory and profile), restricted to a text[] of
 * customer keys. Candidate bills come from the payment documents of those
 * keys via (_branch_id, customer_id); sale lines and every document of each
 * candidate bill are then read by branch + invoice (+ FY date range), never
 * by the unindexed computed bill key alone. The link, observed and qualified
 * CTEs are the same text as the roster-wide definition.
 * Produces customer_keys, customer_documents, candidate_bills, source_bills,
 * customer_links, observed_bills, qualified_bills.
 */
export const qualifiedBillsSql = ({ keysParam, asOfParam, linkOverrides = false }) => {
    const keys = placeholder(keysParam, 'keysParam');
    const asOf = placeholder(asOfParam, 'asOfParam');
    /* U202: a bill a current manual link gives one of the keys is a candidate
       too, even when its payment documents carry another customer ID or none.
       Its showroom, invoice and FY come from the bill key itself
       ("<FY>/<showroom>/<invoice>", the invoice may contain '/'). */
    const candidates = linkOverrides ? `manual_bills AS (
        SELECT k.unique_customer_id,lo.entity_key AS unique_bill_id,
            split_part(lo.entity_key,'/',2)::int AS branch_id,
            substring(lo.entity_key FROM '^[0-9]{4}/[0-9]+/(.+)$') AS invoice_no,
            split_part(lo.entity_key,'/',1)::int AS bill_fy_year
        FROM customer_keys k
        JOIN crm.v_customer_link_current lo ON lo.entity_type='bill' AND lo.action='link' AND lo.unique_customer_id=k.unique_customer_id
        WHERE lo.entity_key ~ '^[0-9]{4}/[1-9][0-9]*/.+$'
    ), candidate_bills AS (
        SELECT DISTINCT unique_bill_id,branch_id::int AS branch_id,invoice_no,bill_fy_year::int AS bill_fy_year FROM customer_documents
        WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL
        UNION
        SELECT unique_bill_id,branch_id,invoice_no,bill_fy_year FROM manual_bills
    )` : `candidate_bills AS (
        SELECT DISTINCT unique_bill_id,branch_id,invoice_no,bill_fy_year FROM customer_documents
        WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL
    )`;
    return `customer_keys AS (
        SELECT DISTINCT key AS unique_customer_id,
            split_part(key,'/',1)::bigint AS branch_id,
            substr(key,strpos(key,'/')+1) AS customer_code
        FROM unnest(${keys}::text[]) AS key
    ), customer_documents AS (
        SELECT k.unique_customer_id,p.unique_bill_id,p._branch_id AS branch_id,p.invoice_no,p.bill_fy_year
        FROM customer_keys k
        JOIN payments.v_collections p ON p._branch_id=k.branch_id AND p.customer_id=k.customer_code
        WHERE p.invoice_date<=${asOf}::date AND NULLIF(TRIM(p.customer_id),'') IS NOT NULL
    ), ${candidates}, source_bills AS (
        SELECT s.unique_bill_id,s._branch_id AS branch_id,${SOURCE_BILL_AGGREGATES}
        FROM candidate_bills cb
        JOIN sales.v_transactions s ON s._branch_id=cb.branch_id AND s.invno=cb.invoice_no
            AND s.sale_date>=make_date(cb.bill_fy_year,4,1) AND s.sale_date<make_date(cb.bill_fy_year+1,4,1)
            AND s.unique_bill_id=cb.unique_bill_id
        -- HISTORICAL join (no is_active filter): a closed showroom's past bills stay in
        -- purchase history, matching the Customer MIS roster (owner decision 14-Sep-2026).
        JOIN core.v_active_branches r ON r.id=s._branch_id
        WHERE r.active_since IS NOT NULL AND s.sale_date>=r.active_since AND s.sale_date<=${asOf}::date
            AND NULLIF(TRIM(s.invno),'') IS NOT NULL
        GROUP BY s.unique_bill_id,s._branch_id
    ), customer_links AS (
        SELECT p.unique_bill_id,${BILL_IDENTITY_AGGREGATES}
        FROM candidate_bills cb
        JOIN payments.v_collections p ON p._branch_id=cb.branch_id AND p.invoice_no=cb.invoice_no
            AND p.unique_bill_id=cb.unique_bill_id
        WHERE p.invoice_date<=${asOf}::date GROUP BY p.unique_bill_id
    ), ${observedAndQualifiedCtes({ linkOverrides })}`;
};

/**
 * One row per requested key:
 * - eligible_bill_count, first/last_qualifying_purchase, eligible_gross,
 *   eligible_returns (absolute), eligible_net: qualifying bills linked only
 *   to this customer. Sums are NULL when there is no qualifying bill.
 * - average_bill_value: eligible_net / eligible_bill_count rounded to paise,
 *   NULL (never 0) when there is no qualifying bill.
 * - last_qualifying_bill_id / _invoice_no / _net: the latest qualifying bill
 *   (purchase date, then bill key, descending); NULL when there is none.
 * - excluded_bill_count: bills linked only to this customer that do not
 *   qualify (zero value, fully returned, return-only, invalid lines, net not
 *   positive, or a payment document with an invoice number but no sale line).
 * - ambiguous_bill_count: bills whose documents carry this customer's ID and
 *   another customer's ID; they count for nobody until reviewed.
 * - payment_document_count: payment documents carrying this customer's ID.
 */
export const customerPurchaseSummarySql = ({ keysParam, asOfParam, linkOverrides = false }) => `WITH ${qualifiedBillsSql({ keysParam, asOfParam, linkOverrides })}, ${linkOverrides ? `key_bills AS (
        SELECT DISTINCT unique_customer_id,unique_bill_id FROM customer_documents
        WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL
        UNION
        SELECT unique_customer_id,unique_bill_id FROM manual_bills
    ), key_bill_states AS (
        -- U202: an overridden bill follows its override, not its documents: linked when a current
        -- manual link names this customer, never ambiguous.
        SELECT kb.unique_customer_id,kb.unique_bill_id,
            CASE WHEN o.entity_key IS NOT NULL THEN FALSE ELSE COALESCE(l.identity_count>1,FALSE) END AS ambiguous,
            CASE WHEN o.entity_key IS NOT NULL THEN (o.action='link' AND o.unique_customer_id=kb.unique_customer_id)
                ELSE COALESCE(l.identity_count=1 AND l.candidate_key=kb.unique_customer_id,FALSE) END AS linked,
            (q.unique_bill_id IS NOT NULL AND q.link_state IN ${LINKED_BILL_STATES_SQL} AND q.unique_customer_id=kb.unique_customer_id) AS qualifying,
            q.invoice_no,q.purchase_date,q.gross_amount,q.return_amount,q.net_amount
        FROM key_bills kb
        LEFT JOIN customer_links l ON l.unique_bill_id=kb.unique_bill_id
        LEFT JOIN crm.v_customer_link_current o ON o.entity_type='bill' AND o.entity_key=kb.unique_bill_id
        LEFT JOIN qualified_bills q ON q.unique_bill_id=kb.unique_bill_id
    )` : `key_bills AS (
        SELECT DISTINCT unique_customer_id,unique_bill_id FROM customer_documents
        WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL
    ), key_bill_states AS (
        SELECT kb.unique_customer_id,kb.unique_bill_id,
            COALESCE(l.identity_count>1,FALSE) AS ambiguous,
            COALESCE(l.identity_count=1 AND l.candidate_key=kb.unique_customer_id,FALSE) AS linked,
            (q.unique_bill_id IS NOT NULL AND q.link_state='direct' AND q.unique_customer_id=kb.unique_customer_id) AS qualifying,
            q.invoice_no,q.purchase_date,q.gross_amount,q.return_amount,q.net_amount
        FROM key_bills kb
        LEFT JOIN customer_links l ON l.unique_bill_id=kb.unique_bill_id
        LEFT JOIN qualified_bills q ON q.unique_bill_id=kb.unique_bill_id
    )`}, bill_summary AS (
        SELECT unique_customer_id,
            COUNT(*) FILTER (WHERE qualifying)::int AS eligible_bill_count,
            MIN(purchase_date) FILTER (WHERE qualifying) AS first_qualifying_purchase,
            MAX(purchase_date) FILTER (WHERE qualifying) AS last_qualifying_purchase,
            SUM(gross_amount) FILTER (WHERE qualifying) AS eligible_gross,
            SUM(return_amount) FILTER (WHERE qualifying) AS eligible_returns,
            SUM(net_amount) FILTER (WHERE qualifying) AS eligible_net,
            (ARRAY_AGG(unique_bill_id ORDER BY purchase_date ASC,unique_bill_id ASC) FILTER (WHERE qualifying))[1] AS first_qualifying_bill_id,
            (ARRAY_AGG(unique_bill_id ORDER BY purchase_date DESC,unique_bill_id DESC) FILTER (WHERE qualifying))[1] AS last_qualifying_bill_id,
            COUNT(*) FILTER (WHERE linked AND NOT qualifying)::int AS excluded_bill_count,
            COUNT(*) FILTER (WHERE ambiguous)::int AS ambiguous_bill_count
        FROM key_bill_states GROUP BY unique_customer_id
    ), document_summary AS (
        SELECT unique_customer_id,COUNT(*)::int AS payment_document_count
        FROM customer_documents GROUP BY unique_customer_id
    )
    SELECT k.unique_customer_id,
        COALESCE(b.eligible_bill_count,0) AS eligible_bill_count,
        b.first_qualifying_purchase::text AS first_qualifying_purchase,
        b.last_qualifying_purchase::text AS last_qualifying_purchase,
        b.eligible_gross,b.eligible_returns,b.eligible_net,
        CASE WHEN b.eligible_bill_count>0 THEN ROUND(b.eligible_net/b.eligible_bill_count,2) END AS average_bill_value,
        b.first_qualifying_bill_id,fb.invoice_no AS first_qualifying_invoice_no,
        b.last_qualifying_bill_id,lb.invoice_no AS last_qualifying_invoice_no,lb.net_amount AS last_qualifying_net,
        COALESCE(b.excluded_bill_count,0) AS excluded_bill_count,
        COALESCE(b.ambiguous_bill_count,0) AS ambiguous_bill_count,
        COALESCE(d.payment_document_count,0) AS payment_document_count
    FROM customer_keys k
    LEFT JOIN bill_summary b ON b.unique_customer_id=k.unique_customer_id
    LEFT JOIN qualified_bills fb ON fb.unique_bill_id=b.first_qualifying_bill_id
    LEFT JOIN qualified_bills lb ON lb.unique_bill_id=b.last_qualifying_bill_id
    LEFT JOIN document_summary d ON d.unique_customer_id=k.unique_customer_id
    ORDER BY k.unique_customer_id`;

/** Figures every summary row carries, in response order. */
export const PURCHASE_SUMMARY_FIELDS = Object.freeze([
    'eligible_bill_count', 'first_qualifying_purchase', 'last_qualifying_purchase',
    'eligible_gross', 'eligible_returns', 'eligible_net', 'average_bill_value',
    /* The first and last eligible bill each carry their own reference, so
       Customer 360 can name the bill behind either date (CLEANUP-R1-G6-FU5,
       DESIGN-R1-G3-FU5). Ties break on the bill id, ascending for the first
       and descending for the last, so the same day never picks both ends. */
    'first_qualifying_bill_id', 'first_qualifying_invoice_no',
    'last_qualifying_bill_id', 'last_qualifying_invoice_no', 'last_qualifying_net',
    'excluded_bill_count', 'ambiguous_bill_count', 'payment_document_count',
]);

/**
 * Purchase summaries for a set of customer keys in ONE statement.
 * Returns Map(key → { basis, as_of, ...PURCHASE_SUMMARY_FIELDS }).
 * Callers check scope before calling; this reads no customer master fields.
 * `linkOverrides` (from crmLinkOverrides.withLinkOverrides) applies the
 * current manual bill links (U202).
 */
export const customerPurchaseSummaries = async ({ keys = [], asOf = todayIST(), db = pool, linkOverrides = false } = {}) => {
    const unique = [...new Set(keys)];
    if (unique.some((key) => !isCustomerKey(key))) fail('A valid customer reference is required.');
    if (!ISO_DATE_RE.test(String(asOf))) fail('Choose a valid as-of date.');
    const summaries = new Map();
    if (!unique.length) return summaries;
    const { rows } = await db.query(customerPurchaseSummarySql({ keysParam: '$1', asOfParam: '$2', linkOverrides }), [unique, asOf]);
    for (const row of rows) {
        const figures = Object.fromEntries(PURCHASE_SUMMARY_FIELDS.map((field) => [field, row[field] ?? null]));
        summaries.set(row.unique_customer_id, { basis: PURCHASE_HISTORY_BASIS, as_of: asOf, ...figures });
    }
    return summaries;
};

/* ─── Selected period ─────────────────────────────────────────────────── */

/**
 * Qualifying bills of the requested key(s) whose purchase date falls in
 * [from, to], evaluated AS OF `to` — the Customer MIS period rule: a return
 * after `to` does not reduce the period, and a payment document dated after
 * `to` cannot link a bill yet. Sums are NULL when no bill qualifies.
 */
export const customerPeriodSummarySql = ({ keysParam, fromParam, toParam, linkOverrides = false }) => {
    const from = placeholder(fromParam, 'fromParam');
    const to = placeholder(toParam, 'toParam');
    return `WITH ${qualifiedBillsSql({ keysParam, asOfParam: to, linkOverrides })}
    SELECT COUNT(*)::int AS eligible_bill_count,SUM(q.gross_amount) AS eligible_gross,
        SUM(q.return_amount) AS eligible_returns,SUM(q.net_amount) AS eligible_net
    FROM qualified_bills q JOIN customer_keys k ON k.unique_customer_id=q.unique_customer_id
    WHERE ${linkOverrides ? `q.link_state IN ${LINKED_BILL_STATES_SQL}` : "q.link_state='direct'"} AND q.purchase_date BETWEEN ${from}::date AND ${to}::date`;
};

/* ─── Purchase inactivity (C360-11) ───────────────────────────────────── */

/* Calendar dates stay 'YYYY-MM-DD' strings end to end, never Date instants,
   so the host timezone cannot shift them. An invalid calendar day is
   rejected, and month arithmetic clamps to the last day of a short month.
   crmCustomerMis.monthsBefore / observedRecency are thin wrappers over these
   (W10-03), so the MIS and the profile share one implementation. */
export const isIsoDate = (value) => {
    const raw = String(value ?? '');
    if (!ISO_DATE_RE.test(raw)) return false;
    const date = new Date(`${raw}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === raw;
};

export const calendarMonthsBefore = (asOf, months) => {
    if (!isIsoDate(asOf)) fail('Choose a valid as-of date.');
    const [year, month, day] = asOf.split('-').map(Number);
    const target = new Date(Date.UTC(year, month - 1 - months, 1));
    const finalDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, finalDay));
    return target.toISOString().slice(0, 10);
};

/** Non-overlapping buckets, most recent first; the last two are never "dormant". */
export const INACTIVITY_BUCKETS = Object.freeze([
    'within_3', 'months_3_6', 'months_6_12', 'months_12_plus', 'never_purchased', 'history_unknown',
]);
export const INACTIVITY_BASIS = 'calendar_months_since_last_observed_qualifying_purchase';

/** The configured first date from which sales history is complete (env SALES_HISTORY_START). */
export const salesHistoryStartConfig = (env = process.env) => {
    const raw = String(env?.SALES_HISTORY_START ?? '').trim();
    if (!raw) return { configured: null, state: 'not_configured' };
    return isIsoDate(raw) ? { configured: raw, state: 'configured' } : { configured: null, state: 'invalid' };
};

/**
 * The configured start as a SQL DATE literal ('NULL::date' when unset or
 * invalid), for statements whose placeholder numbering is fixed. The value is
 * a validated calendar date from server configuration, never request input,
 * so it cannot carry SQL.
 */
export const configuredHistoryStartSql = (config = salesHistoryStartConfig()) => {
    const value = config?.configured;
    return isIsoDate(value) ? `DATE '${value}'` : 'NULL::date';
};

/**
 * History start for one showroom: the later of its roster active_since and
 * the configured SALES_HISTORY_START. Unlike SQL GREATEST, an unknown part
 * makes the start unknown (a showroom with no active_since has no evidence of
 * complete history), so nobody there can be called "never purchased".
 */
export const effectiveHistoryStart = ({ activeSince, configured }) => {
    if (!isIsoDate(activeSince) || !isIsoDate(configured)) return null;
    return activeSince > configured ? activeSince : configured;
};

const optionalIsoDate = (value, name) => {
    if (value === null || value === undefined || value === '') return null;
    if (!isIsoDate(value)) throw new Error(`${name} must be a YYYY-MM-DD calendar date.`);
    return value;
};

/**
 * Purchase-inactivity bucket as of a calendar date.
 * - A last qualifying purchase buckets by calendar months before asOf; an
 *   exact boundary day goes to the OLDER bucket (the MIS recency rule).
 * - No qualifying purchase is "never_purchased" only when the showroom's
 *   history start is known, the customer was created on or after it, and
 *   sales coverage is complete (no pending/stuck heal cell since creation).
 * - Anything else is "history_unknown". Kitty installments, calls, profile
 *   edits and returns never move lastQualifyingPurchase, so they cannot
 *   change the bucket.
 */
export const classifyInactivity = ({ lastQualifyingPurchase, customerCreatedDate, historyStart, coverageComplete, asOf } = {}) => {
    if (!isIsoDate(asOf)) fail('Choose a valid as-of date.');
    const last = optionalIsoDate(lastQualifyingPurchase, 'lastQualifyingPurchase');
    const created = optionalIsoDate(customerCreatedDate, 'customerCreatedDate');
    const start = optionalIsoDate(historyStart, 'historyStart');
    const thresholds = {
        months_3: calendarMonthsBefore(asOf, 3),
        months_6: calendarMonthsBefore(asOf, 6),
        months_12: calendarMonthsBefore(asOf, 12),
    };
    const result = (bucket, reason) => ({
        inactivity_bucket: bucket,
        inactivity_as_of: asOf,
        inactivity_thresholds: thresholds,
        inactivity_basis: INACTIVITY_BASIS,
        inactivity_reason: reason,
        history_start: start,
        coverage_complete: typeof coverageComplete === 'boolean' ? coverageComplete : null,
    });
    if (last) {
        if (last > asOf) return result('history_unknown', 'purchase_after_as_of');
        if (last > thresholds.months_3) return result('within_3', 'last_qualifying_purchase');
        if (last > thresholds.months_6) return result('months_3_6', 'last_qualifying_purchase');
        if (last > thresholds.months_12) return result('months_6_12', 'last_qualifying_purchase');
        return result('months_12_plus', 'last_qualifying_purchase');
    }
    if (!start) return result('history_unknown', 'history_start_unknown');
    if (!created) return result('history_unknown', 'customer_created_date_unknown');
    if (created < start) return result('history_unknown', 'created_before_history_start');
    if (coverageComplete !== true) {
        return result('history_unknown', coverageComplete === false ? 'coverage_incomplete' : 'coverage_unknown');
    }
    return result('never_purchased', 'no_qualifying_purchase_in_complete_history');
};

/**
 * SQL twin of classifyInactivity for list filters: a CASE over caller-built
 * SQL expressions (never user input). The threshold placeholders must hold
 * calendarMonthsBefore(asOf, 3 | 6 | 12); the coverage expression must be a
 * boolean that is TRUE only when coverage is known to be complete.
 */
export const inactivityBucketSql = ({
    lastPurchase, createdDate, historyStart, coverageComplete, asOfParam, months3Param, months6Param, months12Param,
}) => {
    const asOf = placeholder(asOfParam, 'asOfParam');
    const [m3, m6, m12] = [months3Param, months6Param, months12Param].map((value, index) => placeholder(value, ['months3Param', 'months6Param', 'months12Param'][index]));
    return `CASE
        WHEN (${lastPurchase}) > ${asOf}::date THEN 'history_unknown'
        WHEN (${lastPurchase}) > ${m3}::date THEN 'within_3'
        WHEN (${lastPurchase}) > ${m6}::date THEN 'months_3_6'
        WHEN (${lastPurchase}) > ${m12}::date THEN 'months_6_12'
        WHEN (${lastPurchase}) IS NOT NULL THEN 'months_12_plus'
        WHEN (${historyStart}) IS NOT NULL AND (${createdDate}) IS NOT NULL
            AND (${createdDate}) >= (${historyStart}) AND (${coverageComplete}) IS TRUE THEN 'never_purchased'
        ELSE 'history_unknown' END`;
};

/**
 * TRUE when the showroom has an unresolved sales gap on or after a date: a
 * sales.branch_heal_queue cell (keyed by branch code) still 'pending' or
 * 'stuck'. Used to decide whether "never purchased" can be claimed.
 */
export const salesCoverageGapSql = ({ branchCodeExpr, fromDateExpr }) => `EXISTS (SELECT 1 FROM sales.branch_heal_queue hq
        WHERE hq.branch_code=${branchCodeExpr} AND hq.sale_date>=${fromDateExpr} AND hq.status IN ('pending','stuck'))`;

/**
 * SQL twin of effectiveHistoryStart over caller-built expressions: the later
 * of active_since and the configured start, NULL when either is unknown.
 */
export const effectiveHistoryStartSql = ({ activeSinceExpr, configuredExpr }) => `CASE WHEN (${activeSinceExpr}) IS NULL OR (${configuredExpr}) IS NULL
            THEN NULL ELSE GREATEST(${activeSinceExpr},${configuredExpr}) END`;

/**
 * salesCoverageGapSql for a whole list in one grouped pass: the latest
 * unresolved ('pending' or 'stuck') sales heal cell per showroom code.
 * Coverage is complete for a customer created on D when last_gap IS NULL OR
 * last_gap < D — the same answer as salesCoverageGapSql(code, D) is FALSE.
 */
export const SALES_HEAL_GAPS_CTE = `heal_gaps AS (
        SELECT hq.branch_code,MAX(hq.sale_date) AS last_gap FROM sales.branch_heal_queue hq
        WHERE hq.status IN ('pending','stuck') GROUP BY hq.branch_code
    )`;
