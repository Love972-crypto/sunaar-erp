/* ───────────────────────────────────────────────────────────────────────
   Payments insights — analytics over the rename-safe VIEW
   `payments.v_collections` (which projects `branch_code` and
   `branch_name` resolved through the current `branches` table, so any
   showroom rename in `branches` cascades to every dashboard without
   touching historical rows).

   Public API:
     - overviewInsights({ user, view, from, to })   per-view dashboard
     - transactionsList(...)                        paginated raw rows
     - billHealth({ user, from, to })               sales↔payments match

   View slugs:
     dashboard       all rows; headline = SUM(invoice_amt)
     gep             rows where gep <> 0    ; headline = SUM(gep)
     sls             rows where sls <> 0    ; headline = SUM(sls)
     advance         rows where adv <> 0    ; headline = SUM(adv)
     booking         rows where bok <> 0    ; headline = SUM(bok)
     customer-order  rows where coa <> 0    ; headline = SUM(coa)
     others          rows where the regular-mode bucket <> 0
                     headline = SUM(cash+cheque+upi+neft+cc+app+credit+
                                    cn+grn+ibt+sep)

   Branch scope: super_admin/admin see ALL; others limited to
   user.branch_ids (resolved via stable `_branch_id`).

   Returns handling:
     - SUM is signed: a sale row + return row of the same bill net to 0.
     - Returns KPI surfaces fully-returned bills + total return value.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { ensureSchema as ensurePaymentsSchema } from './paymentsStorage.service.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { reportingSelection as reportingSelectionAll, normalizeReportingBranches } from './reportingScope.service.js';

const reportingSelection = (user, branchCode, branchCodes, opts = {}) =>
    reportingSelectionAll(user, branchCode, branchCodes, { ...opts, sellingOnly: true });
export { normalizeReportingBranches };
import { paymentBillCtes } from './paymentBillContract.js';
import { dateOnly } from '../utils/dateOnly.js';
import { reportingDateRange } from '../utils/reportingDates.js';
import { withReportingSnapshot } from './reportingSnapshot.service.js';

/* ─── View configuration ─────────────────────────────────────────────── */

const ALL_MODES = ['app', 'cash', 'cc', 'cheque', 'cn', 'credit', 'neft', 'upi',
                   'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls'];

const OTHERS_MODES = ['cash', 'cheque', 'upi', 'neft', 'cc', 'app', 'credit',
                      'cn', 'grn', 'ibt', 'sep'];

export const VALID_VIEWS = ['dashboard', 'gep', 'sls', 'advance', 'booking',
                            'customer-order', 'others'];

const amountExprFor = (view, alias = '') => {
    const p = alias ? `${alias}.` : '';
    switch (view) {
        case 'gep':            return `COALESCE(${p}gep, 0)`;
        case 'sls':            return `COALESCE(${p}sls, 0)`;
        case 'advance':        return `COALESCE(${p}adv, 0)`;
        case 'booking':        return `COALESCE(${p}bok, 0)`;
        case 'customer-order': return `COALESCE(${p}coa, 0)`;
        case 'others':         return OTHERS_MODES.map((m) => `COALESCE(${p}${m}, 0)`).join(' + ');
        case 'dashboard':
        default:               return `${p}invoice_amt`;
    }
};

const rowFilterFor = (view, alias = '') => {
    const p = alias ? `${alias}.` : '';
    switch (view) {
        case 'gep':            return `COALESCE(${p}gep, 0)    <> 0`;
        case 'sls':            return `COALESCE(${p}sls, 0)    <> 0`;
        case 'advance':        return `COALESCE(${p}adv, 0)    <> 0`;
        case 'booking':        return `COALESCE(${p}bok, 0)    <> 0`;
        case 'customer-order': return `COALESCE(${p}coa, 0)    <> 0`;
        case 'others':         return `(${OTHERS_MODES.map((m) => `COALESCE(${p}${m}, 0)`).join(' + ')}) <> 0`;
        case 'dashboard':
        default:               return '1=1';
    }
};

const methodMixSelect = (alias = '') => {
    const p = alias ? `${alias}.` : '';
    return `jsonb_build_array(${ALL_MODES.map((m) => (
        `jsonb_build_object('mode', '${m}', 'label', '${m.toUpperCase()}', ` +
        `'value', COALESCE(SUM(${p}${m}), 0)::float)`
    )).join(', ')}) AS method_mix`;
};

/* ─── Shared helpers ─────────────────────────────────────────────────── */

// ROSTER (W2-10): report scope. core.v_active_branches exposes the active flag
// without filtering on it, so a closed showroom is excluded explicitly.
const branchScope = (user, startIdx, alias = '') => {
    if (user && ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    const p = alias ? `${alias}.` : '';
    return {
        sql: `AND ${p}_branch_id = ANY($${startIdx}::int[])
            AND EXISTS (SELECT 1 FROM core.v_active_branches reporting_branch
                WHERE reporting_branch.id = ${p}_branch_id AND reporting_branch.is_active = TRUE
                  AND reporting_branch.active_since IS NOT NULL
                  AND ${p}${alias === 's' ? 'sale_date' : 'invoice_date'} >= reporting_branch.active_since)`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
};

export const dateRangeBounds = reportingDateRange;

const buildWhere = (user, from, to, view, alias = '', branchCode = null) => {
    const params = [from, to];
    let idx = 3;
    const p = alias ? `${alias}.` : '';
    let sql = `WHERE ${p}invoice_date >= $1 AND ${p}invoice_date <= $2`
            + ` AND ${rowFilterFor(view, alias)}`;
    if (branchCode) {
        sql += ` AND UPPER(${p}branch_code) = $${idx}`;
        params.push(String(branchCode).trim().toUpperCase());
        idx += 1;
    }
    const bs = branchScope(user, idx, alias);
    sql += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;
    return { sql, params, nextIdx: idx };
};

// The active roster is the expected set; fact presence is observation, never certification.
const rosterRows = (selection, rows, range, nullableFields) => {
    const indexed = new Map(rows.map(row => [Number(row.branch_id), row]));
    return selection.selected.map(branch => {
        const activeSince = dateOnly(branch.active_since);
        const row = indexed.get(Number(branch.id));
        const eligible = activeSince != null && activeSince <= range.to;
        const observed = eligible && Boolean(row);
        const empty = Object.fromEntries(nullableFields.map(field => [field, null]));
        return { ...empty, ...(observed ? row : {}), id: branch.id, branch_id: branch.id, code: branch.code, name: branch.name,
            activeSince, active_since: activeSince, coverage: observed, completeness: 'unverified',
            coverageState: activeSince == null ? 'registered' : !eligible ? 'not_open' : observed ? 'data_present' : 'missing',
            effectiveFrom: eligible ? (activeSince > range.from ? activeSince : range.from) : null };
    });
};

const readSequence = async tasks => {
    const results = [];
    for (const task of tasks) results.push(await task());
    return results;
};

// Scope, headline, count and rows share one database snapshot within a request.
// External GEP calls are deliberately outside this transaction contract.
const withPaymentSnapshot = async (options, work) => {
    dateRangeBounds(options.from, options.to);
    normalizeReportingBranches(options.branchCodes ?? options.branchCode);
    await ensurePaymentsSchema();
    return withReportingSnapshot(work);
};

/* ─── Main entry ─────────────────────────────────────────────────────── */

export const overviewInsights = (options = {}) => withPaymentSnapshot(options, client => overviewInsightsSnapshot(options, client));
const overviewInsightsSnapshot = async ({
    user, view = 'dashboard', from, to, netOnly = false, branchCode = null, branchCodes,
} = {}, client) => {
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);
    const selection = await reportingSelection(user, branchCode, branchCodes, { client });
    user = { role: 'report_scope', branch_ids: selection.ids };
    const safeBranch = selection.public.branchCodes?.length === 1 ? selection.public.branchCodes[0] : null;

    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v, '', safeBranch);
    const amount = amountExprFor(v);

    /* When netOnly=true, hide fully-returned bills from the lists so the
       dashboard surfaces real, current collection.
       Sign-bug workaround: v_bill_net.is_fully_returned is broken (always
       FALSE — qty<0 AND price<0 both signed in sales lines). We detect
       full-return manually: has_return AND sales_return_value >= gross_invoice_amt.
       See docs/CONNECTION_AND_CONVERSION.md §7a. */
    const netFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = c.unique_bill_id
                  AND n.has_return
                  AND COALESCE(n.sales_return_value, 0) >= COALESCE(n.gross_invoice_amt, 0)
           )`
        : '';

    /* All queries below select FROM the resolved VIEW so branch codes are
       always current. Alias `c` is used wherever we add subqueries. */

    /* 1) Headline totals.
       Bill count uses `unique_bill_id` (= fy_year/_branch_id/invoice_no)
       because `invoice_no` alone collides across branches — every branch
       restarts its invoice numbering, so COUNT(DISTINCT invoice_no) at
       company level would under-count by a factor of N branches.
       `unique_customer_id` is used similarly for customers. */
    const totalsSql = `
        SELECT
            CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                       AS value,
            COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                      AS bills,
            COUNT(DISTINCT unique_customer_id)
                FILTER (WHERE customer_id IS NOT NULL
                        AND TRIM(customer_id) <> '')::int            AS customers,
            COUNT(DISTINCT branch_code)::int                         AS branches,
            COUNT(DISTINCT rso_name)
                FILTER (WHERE rso_name IS NOT NULL
                        AND TRIM(rso_name) <> '')::int               AS rsos,
            COUNT(*)::int                                            AS rows,
            CASE WHEN COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL) > 0
                 THEN CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END / COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)
                 ELSE NULL END::float                                AS avg_bill
          FROM payments.v_collections c
         ${whereSql} ${netFilter}`;

    /* 2) Per-mode breakdown */
    const modeSelects = ALL_MODES
        .map((m) => `COALESCE(SUM(${m}), 0)::float AS ${m}`).join(',\n            ');
    const modeSql = `
        SELECT ${modeSelects}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}`;

    /* 3) Top branches — group by resolved branch_code (rename-safe).
          Within a branch, invoice_no is unique → COUNT(DISTINCT invoice_no)
          is fine here, but we still use unique_bill_id to keep the
          formula consistent with the headline. */
    const branchSql = `
        SELECT _branch_id AS branch_id, branch_code AS code, COUNT(*)::int AS rows,
               MAX(branch_name)                                      AS name,
               CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                     AS value,
               COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                    AS bills,
               COUNT(DISTINCT unique_customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers,
               ${methodMixSelect('c')}
         FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY _branch_id, branch_code
         ORDER BY value DESC NULLS LAST`;

    /* 4) Top RSOs. Same RSO name can appear at multiple branches; using
          unique_bill_id correctly counts bills across them. */
    const rsoSql = `
        SELECT COALESCE(NULLIF(TRIM(rso_name),''),'Unassigned') AS name,
               NULLIF(TRIM(rso_name),'') AS source_name,
               CASE WHEN NULLIF(TRIM(rso_name),'') IS NULL THEN 'unassigned' ELSE 'source/' || NULLIF(TRIM(rso_name),'') END AS id,
               CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                     AS value,
               COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                    AS bills,
               COUNT(DISTINCT unique_customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers,
               ${methodMixSelect('c')}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY NULLIF(TRIM(rso_name),'')
         ORDER BY value DESC`;

    /* 5) Daily trend.
          No artificial LIMIT — the WHERE clause already bounds it to the
          selected window. The old LIMIT 90 silently truncated windows
          wider than 90 days. */
    const dailySql = `
        SELECT invoice_date::text                                    AS date,
               CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                     AS value,
               COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                    AS bills
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY invoice_date
         ORDER BY invoice_date DESC`;

    /* 6) Monthly trend — last 13 months anchored on the selected `to`
          date so the chart provides context regardless of how wide the
          user's window is. Honours BOTH the user's role-based branch
          scope AND the explicit showroom filter (the old code only
          applied user scope; explicit showroom filter was ignored on the
          trend chart so it always showed all branches).
          Uses `range.to` only — `from` is irrelevant for the trend
          window since we always step 12 months back from `to`. */
    const monthlyParams = [range.to];
    let monthlyIdx = 2;
    let monthlyBranchClause = '';
    if (safeBranch) {
        monthlyParams.push(safeBranch);
        monthlyBranchClause += ` AND UPPER(branch_code) = $${monthlyIdx}`;
        monthlyIdx += 1;
    }
    const monthlyScope = branchScope(user, monthlyIdx);
    monthlyParams.push(...monthlyScope.params);
    monthlyBranchClause += ` ${monthlyScope.sql}`;
    const monthlyNetFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = v_collections.unique_bill_id
                  AND n.has_return
                  AND COALESCE(n.sales_return_value, 0) >= COALESCE(n.gross_invoice_amt, 0)
           )`
        : '';
    const monthlySql = `
        SELECT TO_CHAR(invoice_date, 'YYYY-MM')                      AS month,
               CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                     AS value,
               COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                    AS bills
          FROM payments.v_collections
         WHERE invoice_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND invoice_date <= $1::date
           AND ${rowFilterFor(v)}
           ${monthlyBranchClause}
           ${monthlyNetFilter}
         GROUP BY TO_CHAR(invoice_date, 'YYYY-MM')
         ORDER BY month DESC
         LIMIT 13`;

    /* 7) Top customers — grouped by unique_customer_id (rename-safe).
          Bills counted via unique_bill_id so a customer with bills at
          multiple branches doesn't double-count when invno collides. */
    const customerSql = `
        SELECT CASE WHEN NULLIF(TRIM(customer_id),'') IS NULL THEN 'unidentified' ELSE unique_customer_id END AS id,
               MAX(NULLIF(TRIM(customer_id),'')) AS customer_id,
               CASE WHEN MAX(NULLIF(TRIM(customer_id),'')) IS NULL THEN 'Walk-in / Unknown Customer' ELSE MAX(cut_name) END AS name,
               CASE WHEN MAX(NULLIF(TRIM(customer_id),'')) IS NULL THEN NULL ELSE MAX(branch_code) END AS branch_code,
               CASE WHEN COUNT(*) FILTER (WHERE (${amount}) IS NULL)>0 THEN NULL ELSE SUM(${amount}) END::float                     AS value,
               COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invoice_no),'') IS NOT NULL)::int                    AS bills,
               MAX(invoice_date)::text                               AS last_date,
               ${methodMixSelect('c')}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY CASE WHEN NULLIF(TRIM(customer_id),'') IS NULL THEN 'unidentified' ELSE unique_customer_id END
         ORDER BY value DESC
         LIMIT 25`;

    const billContract = paymentBillCtes(range, selection.ids);
    const returnsParams = billContract.params;
    const reconParams = billContract.params;
    const showroomHealthParams = billContract.params;
    const knownSum = (field) => `CASE WHEN COUNT(*) FILTER (WHERE ${field} IS NULL)>0 THEN NULL ELSE SUM(${field}) END`;
    const returnsSql = `${billContract.cte}
        SELECT COUNT(*)::int AS bills_total,
               COUNT(*) FILTER (WHERE sale_has_return)::int AS bills_with_return,
               COUNT(*) FILTER (WHERE sale_has_return AND sale_return>=sale_gross)::int AS bills_fully_returned,
               COUNT(*) FILTER (WHERE sale_has_return AND sale_return<sale_gross)::int AS bills_partial_return,
               (${knownSum('sale_gross')})::float AS gross_value,
               (${knownSum('sale_return')})::float AS return_value,
               (${knownSum('sale_gross-sale_return')})::float AS net_value,
               (${knownSum('sale_gross-sale_return')})::float AS legacy_net_invoice_amt
          FROM sales_per_bill`;
    const reconSql = `${billContract.cte},
        sales_side AS (SELECT COUNT(*)::int AS bills,
            (${knownSum('sale_gross')})::float AS gross_value,
            (${knownSum('sale_return')})::float AS return_value,
            (${knownSum('sale_gross-sale_return')})::float AS net_value FROM sales_per_bill),
        payments_side AS (SELECT COUNT(*)::int AS bills,
            (${knownSum('pay_gross')})::float AS gross_value,
            (${knownSum('pay_return')})::float AS return_value,
            (${knownSum('pay_net')})::float AS net_value FROM pay_per_bill)
        SELECT s.bills AS sales_bills, p.bills AS pay_bills,
               s.net_value AS sales_net, s.gross_value AS sales_gross, s.return_value AS sales_return,
               p.net_value AS pay_net, p.gross_value AS pay_gross, p.return_value AS pay_return,
               p.net_value AS legacy_invoice_net,
               s.net_value-p.net_value AS diff_net, s.gross_value-p.gross_value AS diff_gross
          FROM sales_side s CROSS JOIN payments_side p`;
    const showroomHealthSql = `${billContract.cte}
        SELECT branch_id, MAX(branch_code) AS code, MAX(branch_name) AS name,
               COUNT(*)::int AS bills_total,
               COUNT(*) FILTER (WHERE match_status='MATCH')::int AS bills_match,
               COUNT(*) FILTER (WHERE match_status IN ('DIFF_GRN','DIFF_OTHER'))::int AS bills_diff,
               COUNT(*) FILTER (WHERE sale_has_return)::int AS bills_diff_grn,
               COUNT(*) FILTER (WHERE match_status='DIFF_GRN')::int AS bills_return_differences,
               COUNT(*) FILTER (WHERE match_status='DIFF_OTHER')::int AS bills_diff_other,
               COUNT(*) FILTER (WHERE match_status='MISSING')::int AS bills_missing,
               COUNT(*) FILTER (WHERE only_in_pay)::int AS bills_only_pay,
               COUNT(*) FILTER (WHERE match_status='ONLY_SALES')::int AS bills_only_sales,
               COUNT(*) FILTER (WHERE match_status='UNAVAILABLE')::int AS bills_unavailable,
               BOOL_OR(sales_present) AS sales_present, BOOL_OR(payments_present) AS payments_present,
               NULL::int AS bills_return_only_cross_fy,
               COUNT(*) FILTER (WHERE sale_net_value=0 AND pay_net_value=0)::int AS bills_zero_value,
               (CASE WHEN COUNT(*) FILTER (WHERE sales_present AND sale_net_value IS NULL)>0 THEN NULL ELSE SUM(sale_net_value) END)::float AS sale_net_value,
               (CASE WHEN COUNT(*) FILTER (WHERE payments_present AND pay_net_value IS NULL)>0 THEN NULL ELSE SUM(pay_net_value) END)::float AS pay_net_value,
               (CASE WHEN COUNT(*) FILTER (WHERE (sales_present AND sale_net_value IS NULL) OR (payments_present AND pay_net_value IS NULL))>0 THEN NULL
                     ELSE SUM(sale_net_value)-SUM(pay_net_value) END)::float AS value_diff,
               (CASE WHEN COUNT(*) FILTER (WHERE sales_present AND sale_return IS NULL)>0 THEN NULL ELSE -SUM(sale_return) END)::float AS value_diff_grn,
               (CASE WHEN COUNT(*) FILTER (WHERE (sales_present AND sale_net_value IS NULL) OR (payments_present AND pay_net_value IS NULL))>0 THEN NULL ELSE SUM(sale_net_value)-SUM(pay_net_value)+SUM(sale_return) END)::float AS value_diff_other
          FROM per_bill GROUP BY branch_id
         ORDER BY bills_missing DESC, ABS(SUM(sale_net_value)-SUM(pay_net_value)) DESC NULLS LAST`;

    const [totals, modes, branches, rsos, daily, monthly, customers, returns, showroomHealth, reconciliation]
        = await readSequence([
        () => client.query(totalsSql,        params).then((r) => r.rows[0]),
        () => client.query(modeSql,          params).then((r) => r.rows[0]),
        () => client.query(branchSql,        params).then((r) => r.rows),
        () => client.query(rsoSql,           params).then((r) => r.rows),
        () => client.query(dailySql,         params).then((r) => r.rows),
        () => client.query(monthlySql,       monthlyParams).then((r) => r.rows),
        () => client.query(customerSql,      params).then((r) => r.rows),
        () => client.query(returnsSql,       returnsParams).then((r) => r.rows[0]),
        () => client.query(showroomHealthSql, showroomHealthParams).then((r) => r.rows),
        () => client.query(reconSql,         reconParams).then((r) => r.rows[0]),
    ]);

    /* Per-mode mix as % of total ABSOLUTE amount so refunds (if any
     * negative invoice_amt rows ever appear) don't break the % math.
     * Display labels — `grn` mode is the "paid via GRN credit" bucket
     * and is intentionally relabelled to "GRN Credit" so the dashboard
     * never confuses it with the sales-side "GRN Returns" card (see
     * PAYMENTS_CALCULATION_SPEC.md §2.9). */
    const MODE_LABELS = {
        app:    'APP',     cash:   'CASH',   cc:     'CC',     cheque: 'CHEQUE',
        cn:     'CN',      credit: 'CREDIT', neft:   'NEFT',   upi:    'UPI',
        adv:    'Advance', bok:    'Booking',coa:    'COA',    gep:    'GEP',
        grn:    'GRN Credit',                ibt:    'IBT',    sep:    'SEP',     sls: 'SLS',
    };
    const paymentObserved = Number(totals?.rows) > 0;
    const modeTotalRaw = paymentObserved ? ALL_MODES.reduce((sum, mode) => sum + Number(modes?.[mode] ?? 0), 0) : null;
    const modeTotalAbs = paymentObserved ? ALL_MODES.reduce((sum, mode) => sum + Math.abs(Number(modes?.[mode] ?? 0)), 0) : null;
    const byMode = ALL_MODES.map(mode => ({
        mode, label: MODE_LABELS[mode], value: paymentObserved ? Number(modes?.[mode] ?? 0) : null,
        pct: modeTotalAbs > 0 ? Math.abs(Number(modes?.[mode] ?? 0)) / modeTotalAbs * 100 : null,
    })).sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0));
    const salesObserved = Number(returns?.bills_total) > 0;
    const returnsOut = { ...returns, coverage: salesObserved, completeness: 'unverified' };
    if (!salesObserved) for (const key of ['bills_with_return', 'bills_fully_returned', 'bills_partial_return', 'gross_value', 'return_value', 'net_value', 'legacy_net_invoice_amt']) returnsOut[key] = null;
    const netVal = returnsOut.net_value ?? null;
    returnsOut.avg_bill_net = salesObserved && netVal != null ? netVal / returnsOut.bills_total : null;
    const headlineLabels = { dashboard: 'Net invoice value', gep: 'GEP Amount', sls: 'SLS Amount', advance: 'Advance Amount', booking: 'Booking Amount', 'customer-order': 'COA Amount', others: 'Other Amount' };
    const headline = v === 'dashboard'
        ? { label: headlineLabels[v], value: netVal, basis: 'net', compareNet: netVal, compareGross: returnsOut.gross_value ?? null, source: 'sales.v_transactions', formulaVersion: 'payments-v1' }
        : { label: headlineLabels[v], value: totals?.value ?? null, basis: 'mode-gross', compareNet: null, compareGross: totals?.value ?? null, source: 'payments.v_collections', formulaVersion: 'payments-v1' };
    const branchRows = rosterRows(selection, branches, range, ['value', 'bills', 'customers', 'rows', 'method_mix']);
    const healthRows = rosterRows(selection, showroomHealth, range, ['bills_total', 'bills_match', 'bills_diff', 'bills_diff_grn', 'bills_return_differences', 'bills_diff_other', 'bills_missing', 'bills_only_pay', 'bills_only_sales', 'bills_unavailable', 'bills_return_only_cross_fy', 'bills_zero_value', 'sale_net_value', 'pay_net_value', 'value_diff', 'value_diff_grn', 'value_diff_other'])
        .map(row => ({ ...row, sales_present: row.sales_present ?? false, payments_present: row.payments_present ?? false }));
    const observedBranches = branchRows.filter(row => row.coverage).length;
    const monthlyStart = new Date(`${range.to.slice(0, 7)}-01T00:00:00Z`);
    monthlyStart.setUTCMonth(monthlyStart.getUTCMonth() - 12);
    return {
        view: v, range, netOnly, branchCode: safeBranch, selection: selection.public,
        showrooms: selection.roster.map(branch => ({ ...branch, active_since: dateOnly(branch.active_since), activeSince: dateOnly(branch.active_since) })),
        headline,
        totals: { ...totals, value: totals?.value ?? null, avg_bill: totals?.avg_bill ?? null, branches: selection.selected.length, observed_branches: observedBranches, coverage: paymentObserved },
        coverage: { expectedBranches: selection.selected.length, observedBranches, completeness: 'unverified' },
        methodSummary: { total: modeTotalRaw, activeMethodCount: paymentObserved ? byMode.filter(mode => Math.abs(mode.value) > 0).length : null, basis: 'gross', percentBasis: 'absolute_mode_sum' },
        byMode, branches: branchRows, rsos, customers,
        dailyTrend: daily.slice().reverse(), monthlyTrend: monthly.slice().reverse(),
        monthlyTrendRange: { from: monthlyStart.toISOString().slice(0, 10), to: range.to },
        returns: returnsOut, showroomHealth: healthRows,
        reconciliation: { ...reconciliation, differenceSign: 'sales_minus_payments', caption: 'Observed sales net minus payment net in the selected activity dates. A return component does not establish the cause of a difference.' },
        metadata: {
            readConsistency: 'repeatable_read_request', formulaVersion: 'payments-v1', monetaryUnit: 'INR', billIdentity: 'fy/branch_id/invoice_no',
            completeness: 'unverified', dateBasis: 'inclusive_activity_dates', differenceSign: 'sales_minus_payments',
            headlineSource: headline.source, monthlyTrendPeriod: '13_month_context_to_selected_end',
            listsPopulation: netOnly ? 'payments_excluding_fully_returned_bills_using_cached_all_time_fy_bill_net' : 'observed_payment_rows',
            headlineAndHealthPopulation: 'all_observed_sales_and_payments_in_selected_dates',
            unidentifiedInvoices: 'source_amounts_in_lists_but_excluded_from_canonical_bill_counts_and_health',
            customerPopulation: 'top_25_including_unidentified', rsoPopulation: 'all_source_names_including_unassigned',
            returnBreakdown: 'negative_sales_return_component_and_residual_not_causal_classification',
        },
    };
};

/* ─── Showroom catalog — for filter dropdown ─────────────────────────── */
export const listShowrooms = async ({ user } = {}) => {
    const selection = await reportingSelection(user);
    await ensurePaymentsSchema();
    // ROSTER (W2-10): catalog evidence only for active roster showrooms.
    const { rows } = await pool.query(`
        SELECT p._branch_id AS branch_id, MAX(p.invoice_date)::text AS last_payment_date,
               COUNT(*)::int AS payment_rows
          FROM payments.v_collections p JOIN core.v_active_branches b ON b.id=p._branch_id
         WHERE p._branch_id=ANY($1::int[]) AND b.is_active=TRUE
           AND b.active_since IS NOT NULL AND p.invoice_date>=b.active_since
         GROUP BY p._branch_id`, [selection.ids]);
    const indexed = new Map(rows.map(row => [Number(row.branch_id), row]));
    return selection.roster.map(branch => ({
        ...branch, active_since: dateOnly(branch.active_since), activeSince: dateOnly(branch.active_since),
        last_payment_date: indexed.get(Number(branch.id))?.last_payment_date ?? null,
        payment_rows: indexed.get(Number(branch.id))?.payment_rows ?? null,
        coverage: indexed.has(Number(branch.id)), completeness: 'unverified',
    }));
};

/* ─── GEP Issued (Revenue Report parity) ─────────────────────────────
 *  Reconciles the legacy ERP's "GEP Exempted Purchase through C/N"
 *  line in the Revenue Report. Data source is the temp_sp stored
 *  procedure (see reports.service.js) — it returns the old-gold
 *  purchase ledger (each receipt = customer brought gold, showroom
 *  issued a GEP voucher).
 *
 *  Branch <-> boid mapping is DERIVED FROM DATA, not hard-coded.
 *
 *  FIX 2026-08-19: this used to be a literal 5-entry object with the
 *  comment "if more boids appear (new branches), add them here". Nobody
 *  ever did, so the GEP Issued report silently under-reported every
 *  showroom opened after DRG — JMI (boid 7) and N18 (boid 8) were simply
 *  absent from an old-gold report used to reconcile physical metal.
 *
 *  The mapping already exists in the database and fills itself in: the
 *  collections pipeline stores `store_code` as '<boid>-<CODE>', so a new
 *  showroom is mapped on its very first collections sync, with no code
 *  change and no redeploy. Verified live 2026-08-19: 2=CHK 3=MMK 4=DLK
 *  5=PRA 6=DRG 7=JMI 8=N18. See the Branch Roster Contract in AGENTS.md. */
import { gepIssuedLedger } from './reports.service.js';

import { legacyBranchOfficeMappings as gepBranchMapping } from './legacyBranchOfficeMappings.service.js';

const ymdToDmy = value => `${value.slice(8,10)}/${value.slice(5,7)}/${value.slice(0,4)}`;
export const gepFinancialYearWindows = (from, to) => {
    const range = dateRangeBounds(from, to);
    const windows = [];
    let start = range.from;
    while (start <= range.to) {
        const year = Number(start.slice(0,4)) - (Number(start.slice(5,7)) < 4 ? 1 : 0);
        const end = `${year + 1}-03-31` < range.to ? `${year + 1}-03-31` : range.to;
        windows.push({ from: start, to: end, year });
        start = `${year + 1}-04-01`;
    }
    return windows;
};
const nullableNumber = value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const knownTotal = (rows, field) => rows.length && rows.every(row => row[field] != null) ? rows.reduce((sum, row) => sum + row[field], 0) : null;

export const gepIssuedReport = async ({
    user, from, to, branchCode = null, branchCodes, withRows = false,
} = {}, { ledger = gepIssuedLedger } = {}) => {
    const range = dateRangeBounds(from, to);
    const selection = await reportingSelection(user, branchCode, branchCodes);
    // Invalid/disallowed selection has no provider side effects.
    const mapping = selection.selected.length ? await gepBranchMapping() : () => ({ boid: null });
    const byBranch = [];
    const allRows = [];
    for (const branch of selection.selected) {
        const activeSince = dateOnly(branch.active_since);
        const branchBase = { branch_id: branch.id, branch_code: branch.code, name: branch.name, activeSince,
            total_value: null, total_weight: null, receipt_count: null, refund_count: null, coverage: false, completeness: 'unverified' };
        if (!activeSince || activeSince > range.to) {
            byBranch.push({ ...branchBase, status: activeSince ? 'not_open' : 'registered', boid: null });
            continue;
        }
        const route = mapping(branch.id);
        if (!route.boid) { byBranch.push({ ...branchBase, ...route }); continue; }
        const effectiveFrom = activeSince > range.from ? activeSince : range.from;
        const windows = gepFinancialYearWindows(effectiveFrom, range.to);
        const observed = [];
        const outcomes = [];
        // The legacy stored procedure uses FY start year. Requests stay sequential.
        for (const window of windows) {
            try {
                const response = await ledger({ fromDate: ymdToDmy(window.from), toDate: ymdToDmy(window.to), boid: route.boid, coid: 1, year: window.year });
                if (!Array.isArray(response?.recordset)) throw new Error('Missing ledger result');
                const rows = response.recordset.map(row => ({
                    branch_code: branch.code, branch_id: branch.id, boid: route.boid, fy_year: window.year,
                    date_purchased: row.DATEOFITEMPURCHASED, date_received: row.Recivedate,
                    transfer_no: row.GEPTRANSFERNO, gep_no: row.gepno, bo_gep_no: row.BOGEPNO,
                    old_gold_wt: nullableNumber(row.OLDGOLDWT), purity_pct: nullableNumber(row.PURITY),
                    old_gold_kt: nullableNumber(row.OLDGOLDKT), gold_rate: nullableNumber(row.GOLDRATE),
                    gep_amount: nullableNumber(row.GEPAMT), gold_amount: nullableNumber(row.GOLDAMT),
                    deduction: nullableNumber(row.DEDNAMT), refund: row.REFUND == null ? null : String(row.REFUND).trim() === 'YES',
                    payment_mode: row.PYTMODE == null ? null : String(row.PYTMODE).trim(),
                }));
                observed.push(...rows);
                outcomes.push({ ...window, status: !rows.length ? 'empty_response' : rows.some(row => row.gep_amount == null || row.old_gold_wt == null) ? 'unavailable' : 'data_present', observedRows: rows.length });
            } catch {
                outcomes.push({ ...window, status: 'source_error', observedRows: 0 });
            }
        }
        const hasFailures = outcomes.some(window => window.status !== 'data_present');
        const status = !hasFailures ? 'data_present' : observed.length ? 'partial' : outcomes.some(window => window.status === 'source_error') ? 'source_error' : 'empty_response';
        const coverage = !hasFailures && observed.length > 0;
        byBranch.push({ ...branchBase, boid: route.boid, effectiveFrom, status, coverage, windows: outcomes,
            total_value: coverage ? knownTotal(observed, 'gep_amount') : null,
            total_weight: coverage ? knownTotal(observed, 'old_gold_wt') : null,
            receipt_count: coverage ? observed.length : null,
            refund_count: coverage && observed.every(row => row.refund != null) ? observed.filter(row => row.refund).length : null,
            observed: { value: knownTotal(observed, 'gep_amount'), weight: knownTotal(observed, 'old_gold_wt'), receipts: observed.length },
        });
        if (withRows) allRows.push(...observed.map(row => ({ ...row, branch_status: status })));
    }
    const eligible = byBranch.filter(branch => !['registered','not_open'].includes(branch.status));
    const completeObserved = eligible.length > 0 && eligible.every(branch => branch.coverage);
    const totals = {
        value: completeObserved ? knownTotal(eligible, 'total_value') : null,
        weight: completeObserved ? knownTotal(eligible, 'total_weight') : null,
        receipts: completeObserved ? knownTotal(eligible, 'receipt_count') : null,
    };
    return { range, selection: selection.public, totals, byBranch, rows: withRows ? allRows : undefined,
        coverage: { expectedBranches: selection.selected.length, eligibleBranches: eligible.length, observedBranches: eligible.filter(branch => branch.coverage).length, completeness: 'unverified', partial: !completeObserved },
        metadata: { source: 'temp_sp', dateBasis: 'inclusive_purchase_ledger_dates', financialYear: 'April_to_March_start_year', monetaryUnit: 'INR', completeness: 'unverified', emptyResponse: 'no_observed_receipts_not_certified_zero' },
    };
};

/* ─── Paginated transactions list ────────────────────────────────────── */

export const transactionsList = (options = {}) => withPaymentSnapshot(options, client => transactionsListSnapshot(options, client));
const transactionsListSnapshot = async ({
    user, view = 'dashboard', from, to,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', branchCode = null, branchCodes,
} = {}, client) => {
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);
    const selection = await reportingSelection(user, branchCode, branchCodes, { client });
    user = { role: 'report_scope', branch_ids: selection.ids };
    const safeBranch = selection.public.branchCodes?.length === 1 ? selection.public.branchCodes[0] : null;
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v, '', safeBranch);
    let idx = params.length + 1;

    const allParams = [...params];
    let searchClause = '';
    if (q) {
        searchClause = ` AND (UPPER(cut_name)    LIKE $${idx}
                          OR  UPPER(invoice_no)  LIKE $${idx}
                          OR  UPPER(customer_id) LIKE $${idx}
                          OR  UPPER(rso_name)    LIKE $${idx}
                          OR  UPPER(branch_code) LIKE $${idx})`;
        allParams.push(`%${q.toUpperCase()}%`);
        idx += 1;
    }

    const amount = amountExprFor(v);
    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    const countSql = `
        SELECT COUNT(*)::int AS total
          FROM payments.v_collections
         ${whereSql} ${searchClause}`;

    const rowsSql = `
        SELECT invoice_date::text                                    AS date,
               branch_code,
               branch_name,
               invoice_no, doc_id, rownumber, source_row_id, customer_id, cut_name, rso_name,
               unique_bill_id, unique_customer_id, fy_year,
               invoice_amt::float AS invoice_amt,
               ${ALL_MODES.map((m) => `COALESCE(${m}, 0)::float AS ${m}`).join(',\n               ')},
               (${amount})::float                                    AS view_amount
          FROM payments.v_collections
         ${whereSql} ${searchClause}
         ORDER BY invoice_date DESC, view_amount DESC NULLS LAST, unique_bill_id, doc_id, rownumber NULLS LAST, source_row_id
         LIMIT ${safePer} OFFSET ${offset}`;

    const [{ rows: countRows }, { rows }] = await readSequence([
        () => client.query(countSql, allParams),
        () => client.query(rowsSql,  allParams),
    ]);

    return {
        view: v,
        range,
        selection: selection.public,
        metadata: { readConsistency: 'repeatable_read_request', rowIdentity: 'invoice_date/source_code/doc_id', grain: 'voucher_source_record' },
        total: countRows[0]?.total || 0,
        page: safePage,
        perPage: safePer,
        rows,
    };
};

/* ─── Sales↔Payments cross-check (line-level, 2026-05-23) ──────────
 *  Computes per-bill values from the canonical sales.v_transactions and
 *  payments.v_collections identities so:
 *    (a) numbers reconcile with the showroomHealth rollup (which uses
 *        the same line-level approach), and
 *    (b) we bypass the v_bill_net sign-bug that incorrectly classified
 *        GRN-driven mismatches as MATCH.
 *
 *  Status semantics (per spec §2.13–14):
 *    MATCH    – |sale_net − pay_net| < ₹1
 *    DIFF     – mismatch, split by whether sale had a return (GRN) or not
 *    MISSING  – sale exists but no payment voucher in window
 *
 *  `status` param accepts the original three (MATCH/DIFF/MISSING) plus
 *  two narrowed variants:
 *    DIFF_OTHER – DIFF bills WITHOUT a sales return component; no cause inferred
 *    DIFF_GRN   – DIFF bills WITH return component
 *  The frontend usually wants DIFF_OTHER for the "Value differences"
 *  drilldown, since return-bearing differences can be reviewed separately. The label does
 *  not establish that the return caused the difference. */
export const billHealth = (options = {}) => withPaymentSnapshot(options, client => billHealthSnapshot(options, client));
const billHealthSnapshot = async ({
    user, from, to, status = 'all', page = 1, perPage = PAGINATION_PAGE_SIZE, q = '',
    branchCode = null, branchCodes,
} = {}, client) => {
    const range = dateRangeBounds(from, to);
    const selection = await reportingSelection(user, branchCode, branchCodes, { client });
    user = { role: 'report_scope', branch_ids: selection.ids };
    const safeBranch = selection.public.branchCodes?.length === 1 ? selection.public.branchCodes[0] : null;

    const billContract = paymentBillCtes(range, selection.ids);
    const params = [...billContract.params];

    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    /* Search applies to invno / branch_code / customer_name / customer_id
     * — appended at the outer SELECT after the join, so all CTE rows
     * are eligible. */
    const searchParamSlot = params.length + 1;
    let searchClause = '';
    if (q) {
        params.push(`%${String(q).toUpperCase()}%`);
        searchClause = ` AND (
            UPPER(invoice_no) LIKE $${searchParamSlot}
            OR UPPER(branch_code) LIKE $${searchParamSlot}
            OR UPPER(COALESCE(customer_name, '')) LIKE $${searchParamSlot}
            OR COALESCE(customer_id, '') LIKE $${searchParamSlot}
        )`;
    }

    const baseCte = billContract.cte;

    /* Status filter — map the original status values to the new
     * fine-grained ones. DIFF (old) = DIFF_OTHER + DIFF_GRN. */
    let statusFilter = '';
    if (status === 'MATCH') {
        statusFilter = `WHERE match_status = 'MATCH'`;
    } else if (status === 'DIFF') {
        /* Old behaviour — include BOTH GRN and Other diffs. */
        statusFilter = `WHERE match_status IN ('DIFF_OTHER', 'DIFF_GRN')`;
    } else if (status === 'DIFF_OTHER') {
        statusFilter = `WHERE match_status = 'DIFF_OTHER'`;
    } else if (status === 'DIFF_GRN') {
        statusFilter = `WHERE match_status = 'DIFF_GRN'`;
    } else if (['MISSING','ONLY_PAY','ONLY_SALES','UNAVAILABLE'].includes(status)) {
        statusFilter = `WHERE match_status = '${status}'`;
    } else {
        statusFilter = `WHERE 1=1`;
    }
    statusFilter += searchClause;

    const summarySql = `
        ${baseCte}
        SELECT match_status,
               COUNT(*)::int                              AS bills,
               (CASE WHEN COUNT(*) FILTER (WHERE sales_present AND sale_net_value IS NULL)>0 THEN NULL ELSE SUM(sale_net_value) END)::float AS sale_net_value,
               (CASE WHEN COUNT(*) FILTER (WHERE payments_present AND pay_net_value IS NULL)>0 THEN NULL ELSE SUM(pay_net_value) END)::float AS pay_net_value
          FROM per_bill
         GROUP BY match_status`;

    const rowsSql = `
        ${baseCte}
        SELECT branch_code, unique_bill_id, fy_year, sales_present, payments_present,
               invoice_no,
               sale_date::text,
               sale_gross::float,
               sale_return::float,
               sale_net_value::float,
               sale_has_return,
               pay_net_value::float,
               net_value_diff::float,
               match_status,
               rso_name,
               customer_id,
               customer_name,
               top_mode_label,
               top_mode_value::float
          FROM per_bill
         ${statusFilter}
         ORDER BY
            CASE match_status
                WHEN 'MISSING'    THEN 0
                WHEN 'DIFF_OTHER' THEN 1
                WHEN 'DIFF_GRN'   THEN 2
                WHEN 'ONLY_PAY'   THEN 3
                ELSE 4
            END,
            ABS(COALESCE(net_value_diff, 999999999)) DESC NULLS LAST,
            sale_date DESC, unique_bill_id
         LIMIT ${safePer} OFFSET ${offset}`;

    const countSql = `
        ${baseCte}
        SELECT COUNT(*)::int AS total
          FROM per_bill
         ${statusFilter}`;

    const [summary, rows, count] = await readSequence([
        () => client.query(summarySql, params.slice(0, /* CTE only uses params up to end */ params.length - (q ? 1 : 0))).then((r) => r.rows),
        () => client.query(rowsSql,    params).then((r) => r.rows),
        () => client.query(countSql,   params).then((r) => r.rows[0]?.total || 0),
    ]);

    return {
        range,
        branchCode: safeBranch,
        status,
        summary,
        total: count,
        page: safePage,
        perPage: safePer,
        rows,
        selection: selection.public,
        metadata: { readConsistency: 'repeatable_read_request', differenceSign: 'sales_minus_payments', billIdentity: 'fy/branch_id/invoice_no', completeness: 'unverified', summaryScope: 'selected_showrooms_and_dates_before_search_and_status' },
    };
};
