/* Read-only Customer 360 extensions. Existing profile/accounting contracts and
   operational calling registers remain authoritative. */
import { pool } from '../config/db.js';
import { operationalPagination, paged } from '../utils/pagination.js';
import { customerProfile } from './crmInsights.service.js';
import { customerCallOpportunities } from './customerCallOpportunities.service.js';

const fail = (message, status) => {
    const error = new Error(message);
    error.status = status;
    throw error;
};

const requireCeo = (user) => {
    if (user?.role !== 'super_admin') fail('Customer analytics access is required.', 403);
};

const requiredKey = (value, label) => {
    const key = typeof value === 'string' ? value.trim() : '';
    if (!key || key.length > 256) fail(`${label} is required.`, 400);
    return key;
};

const nullableNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const ACCOUNT_NUMBERS = [
    'scheme_amount', 'installment_amount', 'total_installments',
    'paid_installments', 'maturity_amount', 'draw_no', 'pending_installments',
];

const normalizeAccount = (row) => ({
    ...row,
    ...Object.fromEntries(ACCOUNT_NUMBERS.map((field) => [field, nullableNumber(row[field])])),
});

const kittySummary = (accounts, coverage) => {
    const active = accounts.filter((account) => account.is_actionable && account.seen_now);
    const covered = coverage.state === 'covered';
    const pendingKnown = active.every((account) => account.pending_installments !== null);
    const amountKnown = pendingKnown && active.every((account) => account.installment_amount !== null);
    return {
        total_accounts: accounts.length || (covered ? 0 : null),
        active_accounts: covered ? active.length : null,
        pending_installments: covered && pendingKnown
            ? active.reduce((total, account) => total + account.pending_installments, 0) : null,
        estimated_due_amount: covered && amountKnown
            ? active.reduce((total, account) => total + account.pending_installments * account.installment_amount, 0) : null,
    };
};

const financialCoverage = (source, profile) => {
    const expectedDays = nullableNumber(source?.financial_expected_days) ?? 0;
    const paymentDays = nullableNumber(source?.financial_payments_days) ?? 0;
    const salesDays = nullableNumber(source?.financial_sales_days) ?? 0;
    const hasBills = profile.bills.length > 0 || Number(profile.lifetime?.total_bills) > 0;
    const complete = expectedDays > 0 && paymentDays >= expectedDays && salesDays >= expectedDays;
    const state = !source ? 'unknown' : !source.active_since ? 'not_trading'
        : source.active_since > source.financial_to ? 'not_yet_open'
            : complete ? 'covered' : paymentDays > 0 || salesDays > 0 || hasBills ? 'partial' : 'missing';
    return {
        state, complete, has_observed_bills: hasBills,
        from: source?.active_since || null,
        to: source?.financial_to || null,
        expected_days: expectedDays, payments_days: paymentDays, sales_days: salesDays,
        last_synced_at: source?.financial_last_synced_at || null,
        payments_last_synced_at: source?.financial_payments_synced_at || null,
        sales_last_synced_at: source?.financial_sales_synced_at || null,
    };
};

const LIFETIME_METRICS = [
    'total_bills', 'lifetime_gross', 'lifetime_return', 'lifetime_net',
    'bills_with_return', 'bills_fully_returned',
];

/* Bill-level payment columns, in the order the profile already reports them. */
const PAYMENT_MODES = [
    ['cash', 'Cash'], ['cc', 'Card'], ['cheque', 'Cheque'], ['cn', 'Credit note'],
    ['neft', 'NEFT'], ['upi', 'UPI'], ['app', 'App'], ['adv', 'Advance'],
    ['bok', 'Booking'], ['gep', 'GEP'], ['sls', 'SLS'], ['credit', 'Credit'],
    ['coa', 'Customer order'], ['grn', 'GRN credit'], ['ibt', 'Inter-branch'], ['sep', 'SEP'],
];

/**
 * Customer-level payment-method mix, summed from the bills already read.
 *
 * A mode no bill reported stays null — it is unknown, not zero. `reported`
 * counts the bills that actually carried a figure, so the UI can say "12 of 30
 * bills reported this" instead of implying complete coverage. These are source
 * invoice-side figures, NOT a receipt or collection total.
 */
const paymentMix = (bills) => PAYMENT_MODES.map(([key, label]) => {
    let total = null;
    let reported = 0;
    for (const bill of bills) {
        const value = bill[key];
        if (value === null || value === undefined) continue;
        const number = Number(value);
        if (!Number.isFinite(number)) continue;
        reported += 1;
        total = (total ?? 0) + number;
    }
    return { key, label, amount: total, reported_bills: reported };
});

export const customerOverview = async ({ user, uniqueCustomerId } = {}) => {
    requireCeo(user);
    const customerKey = requiredKey(uniqueCustomerId, 'Customer ID');
    const profile = await customerProfile({ user, uniqueCustomerId: customerKey });
    if (!profile) return null;

    const branchId = profile.identity.branch_id;
    const customerId = profile.identity.customer_id;
    const params = [branchId, customerId];
    const [occasionResult, accountResult, coverageResult, activityResult, orderResult, itemResult] = await Promise.all([
        pool.query(`
            SELECT to_char(COALESCE(corrected_birthday, birthday),'YYYY-MM-DD') AS birthday,
                   to_char(COALESCE(corrected_anniversary, anniversary),'YYYY-MM-DD') AS anniversary
              FROM crm.customers
             WHERE branch_id=$1 AND cust_id=$2`, params),
        pool.query(`
            SELECT a.source_record_key, a._branch_id, b.code AS branch_code,
                   a.customer_id, a.scheme_group_id, a.scheme_account_no,
                   a.scheme_type, a.scheme_amount, a.installment_amount,
                   a.total_installments, a.paid_installments, a.pending_installments,
                   a.maturity_amount, a.draw_no, a.draw_status, a.group_status,
                   a.maturity_type, a.is_actionable, a.seen_now, a.last_seen_at,
                   a.rso_name, a.rso_emp_code,
                   to_char(a.enrollment_date,'YYYY-MM-DD') AS enrollment_date,
                   to_char(a.maturity_date,'YYYY-MM-DD') AS maturity_date,
                   to_char(a.account_close_date,'YYYY-MM-DD') AS account_close_date,
                   to_char(a.last_payment_date,'YYYY-MM-DD') AS last_payment_date,
                   to_char(a.draw_date,'YYYY-MM-DD') AS draw_date,
                   ct.id AS current_call_task_id,
                   to_char(ct.cycle_month,'YYYY-MM') AS current_call_cycle_month,
                   CASE WHEN ct.id IS NOT NULL THEN COALESCE(ce.call_status,'pending') END AS current_call_status,
                   to_char(ce.follow_up_date,'YYYY-MM-DD') AS current_follow_up_date,
                   (ct.id IS NOT NULL AND ct.source_active IS TRUE) AS call_editable
              FROM kitty.scheme_customer_accounts a
              LEFT JOIN core.branches b ON b.id=a._branch_id
              LEFT JOIN LATERAL (
                  SELECT t.id,t.cycle_month,t.source_active
                    FROM crm.scheme_call_tasks t
                   WHERE t.scheme_account_key=a.source_record_key
                     AND t.branch_id=a._branch_id AND t.customer_id=a.customer_id
                     AND t.cycle_month=date_trunc('month',NOW() AT TIME ZONE 'Asia/Kolkata')::date
                   LIMIT 1
              ) ct ON TRUE
              LEFT JOIN LATERAL (
                  SELECT e.call_status,e.follow_up_date FROM crm.scheme_call_events e
                   WHERE e.task_id=ct.id ORDER BY e.created_at DESC,e.id DESC LIMIT 1
              ) ce ON TRUE
             WHERE a._branch_id=$1 AND a.customer_id=$2
             ORDER BY a.is_actionable DESC, a.seen_now DESC,
                      a.enrollment_date DESC NULLS LAST, a.source_record_key`, params),
        pool.query(`
            SELECT COALESCE(s.coverage_state,
                       CASE WHEN b.active_since IS NULL THEN 'not_trading' ELSE 'unknown' END) AS state,
                   s.last_sync_at AS last_synced_at,
                   to_char(b.active_since,'YYYY-MM-DD') AS active_since,
                   to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS financial_to,
                   GREATEST(0,(NOW() AT TIME ZONE 'Asia/Kolkata')::date-b.active_since+1) AS financial_expected_days,
                   p.covered_days AS financial_payments_days, d.covered_days AS financial_sales_days,
                   p.last_sync_at AS financial_payments_synced_at,
                   d.last_sync_at AS financial_sales_synced_at,
                   CASE WHEN p.last_sync_at IS NOT NULL AND d.last_sync_at IS NOT NULL
                        THEN LEAST(p.last_sync_at,d.last_sync_at) END AS financial_last_synced_at
              FROM core.v_active_branches b
              LEFT JOIN kitty.scheme_calling_branch_sync s ON s.branch_id=b.id
              LEFT JOIN LATERAL (
                  SELECT COUNT(DISTINCT invoice_date)::int AS covered_days, MAX(last_sync_at) AS last_sync_at
                    FROM payments.branch_day_sync
                   WHERE branch_code=b.code AND invoice_date BETWEEN b.active_since
                       AND (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              ) p ON TRUE
              LEFT JOIN LATERAL (
                  SELECT COUNT(DISTINCT sale_date)::int AS covered_days, MAX(last_sync_at) AS last_sync_at
                    FROM sales.branch_day_sync
                   WHERE branch_code=b.code AND sale_date BETWEEN b.active_since
                       AND (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              ) d ON TRUE
             WHERE b.id=$1`, [branchId]),
        pool.query(`
            SELECT * FROM (
                SELECT 'scheme:' || e.id::text AS id, 'scheme_call' AS kind,
                       'Kitty call' AS label, e.created_at AS occurred_at,
                       e.call_status AS status, e.remark, e.follow_up_date,
                       e.actor_name, e.task_id,
                       to_char(t.cycle_month,'YYYY-MM') AS cycle_month,
                       t.scheme_account_key AS source_key,t.source_active,
                       NULL::date AS celebration_date
                  FROM crm.scheme_call_events e
                  JOIN crm.scheme_call_tasks t ON t.id=e.task_id
                 WHERE t.branch_id=$1 AND t.customer_id=$2
                UNION ALL
                SELECT 'celebration:' || ce.id::text AS id, 'celebration' AS kind,
                       'Celebration call' AS label,
                       COALESCE(ce.wished_at,ce.updated_at) AS occurred_at,
                       ce.call_status AS status, ce.notes AS remark,
                       NULL::date AS follow_up_date, ce.wished_by_name AS actor_name,
                       NULL::bigint AS task_id, NULL::text AS cycle_month,
                       NULL::text AS source_key,NULL::boolean AS source_active,
                       ce.celebration_date
                  FROM crm.celebrations ce
                 WHERE ce.branch_id=$1 AND ce.cust_id=$2
            ) activity
            ORDER BY occurred_at DESC NULLS LAST, id DESC`, params),
        pool.query(`
            SELECT d.id, d.order_no, d.product_name, d.qty, d.status, d.synced_at,
                   to_char(d.order_date,'YYYY-MM-DD') AS order_date,
                   to_char(d.delivery_date,'YYYY-MM-DD') AS delivery_date
              FROM orders.advance_order_detail d
             WHERE d._branch_id=$1 AND d.customer_id::text=$2
             ORDER BY (d.status='open') DESC,
                      d.order_date DESC NULLS LAST, d.id DESC`, params),
        /* Jewellery quantity, weight and diamond carat for the whole customer.
           Sold and returned are kept apart and never netted into one figure.
           A SUM over zero rows is NULL, which is exactly what "no data" means
           here — the *_missing_lines counters say how complete the rest is. */
        pool.query(`
            SELECT COUNT(*)::int AS line_count,
                   COUNT(DISTINCT s.unique_bill_id)::int AS billed_count,
                   SUM(GREATEST(COALESCE(s.qty,0),0))::int AS gross_pieces,
                   SUM(GREATEST(-COALESCE(s.qty,0),0))::int AS return_pieces,
                   SUM(s.gw) FILTER (WHERE s.qty > 0)::float AS gross_weight,
                   SUM(ABS(s.gw)) FILTER (WHERE s.qty < 0)::float AS return_weight,
                   SUM(s.nw) FILTER (WHERE s.qty > 0)::float AS gross_net_weight,
                   SUM(ABS(s.nw)) FILTER (WHERE s.qty < 0)::float AS return_net_weight,
                   SUM(s.dmdwt) FILTER (WHERE s.qty > 0)::float AS gross_diamond_weight,
                   SUM(ABS(s.dmdwt)) FILTER (WHERE s.qty < 0)::float AS return_diamond_weight,
                   COUNT(*) FILTER (WHERE s.gw IS NULL)::int AS gross_weight_missing_lines,
                   COUNT(*) FILTER (WHERE s.nw IS NULL)::int AS net_weight_missing_lines,
                   COUNT(*) FILTER (WHERE s.dmdwt IS NULL)::int AS diamond_weight_missing_lines
              FROM sales.v_transactions s
              JOIN payments.v_bill_net b ON b.unique_bill_id = s.unique_bill_id
             WHERE b.unique_customer_id = $1`, [profile.identity.unique_customer_id]),
    ]);

    const accounts = accountResult.rows.map(normalizeAccount);
    const sourceCoverage = coverageResult.rows[0];
    const coverage = {
        state: sourceCoverage?.state || 'unknown',
        last_synced_at: sourceCoverage?.last_synced_at || null,
        active_since: sourceCoverage?.active_since || null,
    };
    const financial = financialCoverage(sourceCoverage, profile);
    const financialAmountBasis = financial.has_observed_bills ? 'observed_bills'
        : financial.complete ? 'verified_empty' : 'unknown';
    // An absent bill cannot prove no purchase when source days are missing.
    // Keep legacy customerProfile unchanged; only this overview masks unknowns.
    const lifetime = financialAmountBasis === 'unknown' ? {
        ...profile.lifetime,
        ...Object.fromEntries(LIFETIME_METRICS.map((field) => [field, null])),
    } : profile.lifetime;
    const warnings = [{
        code: 'receipt_ledger_unavailable',
        message: 'Kitty due amounts are estimates from scheduled installments. Receipt-level collection is not available.',
    }];
    if (coverage.state !== 'covered') {
        warnings.push({
            code: 'kitty_coverage_incomplete',
            message: 'Current kitty coverage is incomplete for this showroom. Retained account history may be shown.',
        });
    }
    if (!financial.complete) {
        warnings.push({
            code: 'financial_coverage_incomplete',
            message: financial.has_observed_bills
                ? 'Purchase history has source gaps. Amounts reflect linked bills available so far.'
                : 'Purchase history is incomplete. No linked bills does not establish no purchases or zero spend.',
        });
    }

    let callOpportunities;
    try {
        callOpportunities = await customerCallOpportunities({ user, profile, sourceCoverage,
            occasions: occasionResult.rows[0], accounts, activity: activityResult.rows });
    } catch {
        // Preserve the verified profile if the optional suggestion reader is
        // unavailable. The visible state is not a claim that no call is due.
        callOpportunities = { mode: 'unavailable', items: [], omissions: [], source_warnings: [
            { code: 'call_opportunities_unavailable', message: 'Call opportunities could not be checked. Refresh the profile to try again.' },
        ] };
    }
    /* The profile's full bill array stays server-side: the calling policy above
       needs every bill to judge thank-you and inactivity. The RESPONSE carries
       only the first canonical page, so a long-standing customer does not ship
       hundreds of rows to the browser for a 15-row table. */
    const billPaging = operationalPagination({ page: 1 });
    const allBills = Array.isArray(profile.bills) ? profile.bills : [];
    const itemSummary = itemResult.rows[0] || null;

    return {
        ...profile,
        lifetime,
        bills: allBills.slice(0, billPaging.limit),
        bills_pagination: {
            page: 1, perPage: billPaging.limit, total: allBills.length,
            pages: Math.max(1, Math.ceil(allBills.length / billPaging.limit)),
        },
        /* Sold and returned stay separate; nulls stay null. */
        item_summary: financialAmountBasis === 'unknown' ? null : itemSummary,
        payment_mix: financialAmountBasis === 'unknown' ? null : paymentMix(allBills),
        occasions: occasionResult.rows[0] || { birthday: null, anniversary: null },
        kitty: { summary: kittySummary(accounts, coverage), accounts, coverage },
        activity: activityResult.rows,
        related_records: { orders: orderResult.rows },
        call_opportunities: callOpportunities,
        source_quality: {
            customer_last_synced_at: profile.identity.last_synced_at || null,
            financial_history_basis: 'available_history',
            financial_coverage: financial,
            financial_amount_basis: financialAmountBasis,
            receipt_ledger_available: false,
            kitty_amount_basis: 'scheduled_installments',
            warnings,
        },
    };
};

/**
 * One canonical page of this customer's bills.
 *
 * Adds the three columns the profile payload cannot cheaply carry for every
 * bill — financial year, item count and weight — by aggregating the sale lines
 * for just the fifteen bills on this page. Item count and weight are NULL when
 * no sale line is linked; that is missing source, not a zero-weight bill.
 */
export const customerBills = async ({ user, uniqueCustomerId, page } = {}) => {
    requireCeo(user);
    const customerKey = requiredKey(uniqueCustomerId, 'Customer ID');
    const paging = operationalPagination({ page });
    if (!Number.isSafeInteger(paging.offset)) fail('Page is out of range.', 400);

    const exists = await pool.query(
        `SELECT 1 FROM crm.customers WHERE unique_customer_id=$1 LIMIT 1`, [customerKey]);
    if (!exists.rows[0]) fail('Customer not found.', 404);

    const [countResult, rowsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM payments.v_bill_net b
                     WHERE b.unique_customer_id=$1`, [customerKey]),
        pool.query(`
            SELECT b.unique_bill_id, b.invoice_no, b.fy_year,
                   to_char(b.bill_first_date,'YYYY-MM-DD') AS bill_first_date,
                   b.branch_code, b.branch_name, b.rso_name, b.rso_emp_code,
                   b.gross_invoice_amt::float AS gross_amt,
                   b.sales_return_value::float AS return_amt,
                   (b.gross_invoice_amt - b.sales_return_value)::float AS net_amt,
                   b.total_paid::float AS total_paid,
                   b.has_return AS sale_has_return,
                   (b.has_return AND COALESCE(b.sales_return_value,0) >= COALESCE(b.gross_invoice_amt,0)) AS sale_fully_returned,
                   (b.has_return AND COALESCE(b.sales_return_value,0) <  COALESCE(b.gross_invoice_amt,0)) AS is_partial_return,
                   b.net_app::float AS app, b.net_cash::float AS cash, b.net_cc::float AS cc,
                   b.net_cheque::float AS cheque, b.net_cn::float AS cn, b.net_credit::float AS credit,
                   b.net_neft::float AS neft, b.net_upi::float AS upi, b.net_adv::float AS adv,
                   b.net_bok::float AS bok, b.net_coa::float AS coa, b.net_gep::float AS gep,
                   b.net_grn::float AS grn, b.net_ibt::float AS ibt, b.net_sep::float AS sep,
                   b.net_sls::float AS sls
              FROM payments.v_bill_net b
             WHERE b.unique_customer_id=$1
             ORDER BY b.bill_first_date DESC NULLS LAST, b.unique_bill_id DESC
             LIMIT $2 OFFSET $3`, [customerKey, paging.limit, paging.offset]),
    ]);

    /* Item totals for exactly the bills on this page, in ONE grouped pass.
       sales.transactions is month-partitioned and has no index on the view's
       computed bill key, so a per-bill LATERAL re-scans every partition
       fifteen times — measured 4.1s against 0.28s for this grouped read. */
    const billIds = rowsResult.rows.map((row) => row.unique_bill_id);
    let itemsByBill = new Map();
    if (billIds.length) {
        const itemResult = await pool.query(`
            SELECT s.unique_bill_id,
                   SUM(GREATEST(COALESCE(s.qty,0),0))::int AS gross_pieces,
                   SUM(GREATEST(-COALESCE(s.qty,0),0))::int AS return_pieces,
                   SUM(s.gw) FILTER (WHERE s.qty > 0)::float AS gross_weight,
                   SUM(s.nw) FILTER (WHERE s.qty > 0)::float AS gross_net_weight,
                   SUM(s.dmdwt) FILTER (WHERE s.qty > 0)::float AS gross_diamond_weight
              FROM sales.v_transactions s
             WHERE s.unique_bill_id = ANY($1::text[])
             GROUP BY 1`, [billIds]);
        itemsByBill = new Map(itemResult.rows.map((row) => [row.unique_bill_id, row]));
    }
    // A bill with no linked sale line keeps nulls: unknown, not zero weight.
    const rows = rowsResult.rows.map((row) => ({
        ...row,
        gross_pieces: itemsByBill.get(row.unique_bill_id)?.gross_pieces ?? null,
        return_pieces: itemsByBill.get(row.unique_bill_id)?.return_pieces ?? null,
        gross_weight: itemsByBill.get(row.unique_bill_id)?.gross_weight ?? null,
        gross_net_weight: itemsByBill.get(row.unique_bill_id)?.gross_net_weight ?? null,
        gross_diamond_weight: itemsByBill.get(row.unique_bill_id)?.gross_diamond_weight ?? null,
    }));
    const result = paged(rows, countResult.rows[0]?.total, paging);
    return {
        rows: result.data,
        pagination: result.pagination,
        definitions: {
            weight_basis: 'Weight and carat are summed from the sale lines linked to each bill. A blank value means no linked line carried that measure, not a zero weight.',
            amount_basis: 'Gross, return and net retain the corrected return-sign convention. Returns are attributed to the original bill date.',
        },
    };
};

export const customerBillItems = async ({ user, uniqueCustomerId, uniqueBillId, page } = {}) => {
    requireCeo(user);
    const customerKey = requiredKey(uniqueCustomerId, 'Customer ID');
    const billKey = requiredKey(uniqueBillId, 'Bill ID');
    const paging = operationalPagination({ page });
    if (!Number.isSafeInteger(paging.offset)) fail('Page is out of range.', 400);
    const params = [customerKey, billKey];

    const billResult = await pool.query(`
        SELECT b.unique_bill_id
          FROM payments.v_bill_net b
         WHERE b.unique_customer_id=$1 AND b.unique_bill_id=$2
           AND EXISTS (SELECT 1 FROM crm.customers c WHERE c.unique_customer_id=$1)
         LIMIT 1`, params);
    if (!billResult.rows[0]) fail('Bill not found for this customer.', 404);

    // Keep customer ownership in both reads as well as the initial guard.
    const fromSql = `FROM sales.v_transactions s
        JOIN payments.v_bill_net b ON b.unique_bill_id=s.unique_bill_id
        WHERE b.unique_customer_id=$1 AND b.unique_bill_id=$2`;
    const [countResult, rowsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total ${fromSql}`, params),
        pool.query(`
            SELECT to_char(s.sale_date,'YYYY-MM-DD') AS sale_date,
                   s.unique_bill_id, s.invoice_no, s.branch_code, s.tagid,
                   s.mastercat, s.productcat, s.cat, s._main_category, s.qty,
                   s.finalsalepricewithtax::float AS finalsalepricewithtax,
                   s.gw::float AS gw, s.nw::float AS nw, s.dmdwt::float AS dmdwt,
                   s.rso_name,
                   /* The signs already say this, but every consumer was left to
                      re-derive it and the desktop table simply did not. */
                   (COALESCE(s.qty,0) < 0) AS is_return
              ${fromSql}
             ORDER BY s.sale_date DESC, s.tagid, s.qty DESC,
                      s.unique_bill_id, s.finalsalepricewithtax
             LIMIT $3 OFFSET $4`, [...params, paging.limit, paging.offset]),
    ]);
    const result = paged(rowsResult.rows, countResult.rows[0]?.total, paging);
    return {
        rows: result.data,
        pagination: result.pagination,
        definitions: {
            sign_basis: 'Return lines keep their source negative quantity and amount and are flagged is_return. They are never shown as a positive sale.',
            weight_basis: 'Blank weight or carat means the source line carried no measure, not a zero.',
        },
    };
};

/** Voucher rows retain the source signs and nulls; invoice_amt is not a
 *  collection total. The customer and canonical bill must match every read. */
export const customerBillPayments = async ({ user, uniqueCustomerId, uniqueBillId, page } = {}) => {
    requireCeo(user);
    const customerKey = requiredKey(uniqueCustomerId, 'Customer ID');
    const billKey = requiredKey(uniqueBillId, 'Bill ID');
    const paging = operationalPagination({ page });
    if (!Number.isSafeInteger(paging.offset)) fail('Page is out of range.', 400);
    const params = [customerKey, billKey];
    const billResult = await pool.query(`
        SELECT b.unique_bill_id
          FROM payments.v_bill_net b
         WHERE b.unique_customer_id=$1 AND b.unique_bill_id=$2
           AND EXISTS (SELECT 1 FROM crm.customers c WHERE c.unique_customer_id=$1)
         LIMIT 1`, params);
    if (!billResult.rows[0]) fail('Bill not found for this customer.', 404);

    const fromSql = `FROM payments.v_collections p
        WHERE p.unique_customer_id=$1 AND p.unique_bill_id=$2
          AND EXISTS (SELECT 1 FROM payments.v_bill_net b
              WHERE b.unique_customer_id=$1 AND b.unique_bill_id=$2)`;
    const [countResult, rowsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total ${fromSql}`, params),
        pool.query(`
            SELECT jsonb_build_array(p.unique_bill_id,p.invoice_date,p.doc_id,p.rownumber,
                       md5(COALESCE(p.raw_row::text,'')))::text AS row_key,
                   to_char(p.invoice_date,'YYYY-MM-DD') AS invoice_date,
                   p.unique_bill_id,p.invoice_no,p.branch_code,p.doc_id,p.rownumber,
                   p.invoice_amt,p.rso_name,p.rso_emp_code,
                   p.app,p.cash,p.cc,p.cheque,p.cn,p.credit,p.neft,p.upi,
                   p.adv,p.bok,p.coa,p.gep,p.grn,p.ibt,p.sep,p.sls,p.synced_at
              ${fromSql}
             ORDER BY p.invoice_date DESC,p.doc_id,p.rownumber NULLS LAST,p.raw_row::text NULLS LAST
             LIMIT $3 OFFSET $4`, [...params, paging.limit, paging.offset]),
    ]);
    // Source PK is (date, raw branch code, doc_id). The view's branch code is
    // rename-aware; raw_row retains the original branch spelling, so it breaks
    // source-alias ties without joining the source table and multiplying rows.
    // The source JSON is used only for ordering/display identity, never exposed.
    const result = paged(rowsResult.rows, countResult.rows[0]?.total, paging);
    return {
        rows: result.data,
        pagination: result.pagination,
        definitions: {
            amount_basis: 'Source invoice amount and payment methods retain their recorded signs and unknown values. Invoice amount does not represent cash received; payment methods can include adjustments.',
            ledger_basis: 'Payment documents linked to this customer and bill. Kitty receipt-level collections require a separate verified source.',
        },
    };
};
